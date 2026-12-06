import { EventEmitter } from 'events';
import {
  EndSensitivity,
  GoogleGenAI,
  LiveServerMessage,
  MediaModality,
  Modality,
  Session,
  StartSensitivity,
} from '@google/genai';
import { Logger } from '@nestjs/common';
import { config } from '../config';
import { metrics } from '../metrics';
import { StoreService } from '../store/store.service';
import { Conversation } from '../store/types';
import { nowIso } from '../store/time';
import { buildSystemPrompt, CallContext, kickoffMessage } from './prompt';
import { endCallDeclaration, runTool, ToolEffects, toolDeclarations } from './tools';
import { SummaryService } from './summary.service';
import { TimeoutError, withTimeout } from './timeout';

/** Longest we wait for Gemini Live to accept a call. A hung connect would hold a voice line. */
const LIVE_CONNECT_MS = 10_000;
/** A frame louder than this (RMS of PCM16) counts as the caller speaking. Raise it on noisy lines. */
const SPEECH_RMS = 500;
/** A longer gap than this is not a reply to what the caller said. */
const MAX_LATENCY_MS = 15_000;

function rms(pcm: Buffer): number {
  const n = pcm.length >> 1;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += pcm.readInt16LE(i * 2) ** 2;
  return n ? Math.sqrt(sum / n) : 0;
}

/**
 * One live voice conversation with Gemini.
 *
 * Events:
 *  - 'audio'        (pcm16 24 kHz mono Buffer)  → play to the caller
 *  - 'interrupted'  ()                          → caller barged in: drop any queued audio NOW
 *  - 'transcript'   ({role, text})              → live captions for the UI
 *  - 'handoff'      ({reason, urgency})
 *  - 'latency'      ({ms, afterTool})           → end of caller speech to first reply audio
 *  - 'ended'        (Conversation)
 */
export class LiveAgentSession extends EventEmitter {
  private readonly log = new Logger('LiveAgentSession');
  private session?: Session;
  private closed = false;
  readonly conversation: Conversation;
  private pending = { customer: '', agent: '' };
  /** When the audio sent so far will have finished playing (ms since epoch). */
  private playsUntil = 0;
  private limitTimer?: NodeJS.Timeout;
  private wrappingUp = false;
  /** Server messages are handled one at a time, in arrival order. */
  private queue: Promise<unknown> = Promise.resolve();
  // Latency tracking.
  private lastSpeechAt = 0;
  private awaitingReply = false;
  private toolSinceSpeech = false;
  /** True while a reply is arriving, so only its first audio chunk is timed. */
  private replying = false;

  constructor(
    private readonly ai: GoogleGenAI,
    private readonly store: StoreService,
    private readonly summaries: SummaryService,
    private readonly ctx: CallContext,
    private readonly effects: ToolEffects = {},
  ) {
    super();
    this.conversation = store.createConversation(ctx.channel, ctx.direction, ctx.customerPhone);
  }

  async start() {
    const biz = this.store.getBusiness();
    const g = config.gemini;
    const connecting = this.ai.live.connect({
      model: g.liveModel,
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: buildSystemPrompt(biz, this.ctx),
        tools: [{ functionDeclarations: [...toolDeclarations, endCallDeclaration] }],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: g.voiceName } } },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // Barge-in tuning: low start sensitivity ignores line noise and "hmm"s,
        // high end sensitivity keeps replies snappy.
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity:
              g.vadStartSensitivity === 'HIGH' ? StartSensitivity.START_SENSITIVITY_HIGH : StartSensitivity.START_SENSITIVITY_LOW,
            endOfSpeechSensitivity:
              g.vadEndSensitivity === 'LOW' ? EndSensitivity.END_SENSITIVITY_LOW : EndSensitivity.END_SENSITIVITY_HIGH,
            prefixPaddingMs: g.vadPrefixPaddingMs,
            silenceDurationMs: g.vadSilenceMs,
          },
        },
        // Long calls: let the server compress older context instead of failing.
        contextWindowCompression: { slidingWindow: {} },
      },
      callbacks: {
        onmessage: (m) => {
          this.queue = this.queue
            .then(() => this.onMessage(m))
            .catch((e) => this.log.error(`Could not handle a Gemini message: conversation=${this.conversation.id} ${e}`, e?.stack));
        },
        onerror: (e) => {
          metrics.count('live_error');
          this.log.error(`Gemini Live error: conversation=${this.conversation.id} ${e?.message ?? e}`);
        },
        onclose: (e) => {
          this.log.log(`Gemini Live closed: conversation=${this.conversation.id} ${e?.reason ?? ''}`);
          void this.end();
        },
      },
    });
    try {
      this.session = await withTimeout(connecting, LIVE_CONNECT_MS, 'Gemini Live connect');
    } catch (e) {
      metrics.count(e instanceof TimeoutError ? 'live_connect_timeout' : 'live_connect_failed');
      this.log.error(`Gemini Live connect failed: conversation=${this.conversation.id} ${e}`);
      // If it connects after we gave up, close it so no session is left open.
      connecting.then((late) => late.close()).catch(() => {});
      throw e;
    }
    this.addLine('system', `Call started (${this.ctx.channel}, ${this.ctx.direction})`);
    this.session.sendRealtimeInput({ text: kickoffMessage(biz, this.ctx) });
    if (!this.closed) this.limitTimer = setTimeout(() => this.wrapUp(), config.maxCallSeconds * 1000);
  }

  /** Feed caller audio: PCM16 mono 16 kHz. */
  sendAudio(pcm16k: Buffer) {
    if (this.closed || !this.session) return;
    if (rms(pcm16k) > SPEECH_RMS) {
      this.lastSpeechAt = Date.now();
      this.awaitingReply = true;
      this.toolSinceSpeech = false;
    }
    this.session.sendRealtimeInput({ audio: { data: pcm16k.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
  }

  /** Type a message into the call (handy for demos and testing). */
  sendText(text: string) {
    if (this.closed || !this.session) return;
    this.addLine('customer', text);
    this.awaitingReply = false; // typed turns have no speech to time
    this.session.sendRealtimeInput({ text });
  }

  private async onMessage(m: LiveServerMessage) {
    const sc = m.serverContent;
    if (sc?.interrupted) {
      this.flush('agent', ' …[interrupted]');
      this.playsUntil = 0;
      this.awaitingReply = false;
      this.replying = false;
      this.emit('interrupted');
    }
    for (const part of sc?.modelTurn?.parts ?? []) {
      if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
        if (!this.replying) {
          this.replying = true;
          this.recordLatency();
        }
        const pcm = Buffer.from(part.inlineData.data, 'base64');
        this.playsUntil = Math.max(Date.now(), this.playsUntil) + pcm.length / 48; // 24 kHz PCM16 = 48 bytes/ms
        this.emit('audio', pcm);
      }
    }
    if (sc?.inputTranscription?.text) {
      this.flush('agent');
      this.pending.customer += sc.inputTranscription.text;
      this.emit('transcript', { role: 'customer', text: sc.inputTranscription.text, partial: true });
    }
    if (sc?.outputTranscription?.text) {
      this.flush('customer');
      this.pending.agent += sc.outputTranscription.text;
      this.emit('transcript', { role: 'agent', text: sc.outputTranscription.text, partial: true });
    }
    if (sc?.turnComplete) {
      this.replying = false;
      this.flush('customer');
      this.flush('agent');
    }

    if (m.toolCall?.functionCalls?.length) {
      this.toolSinceSpeech = true;
      this.flush('customer');
      const responses = [];
      for (const fc of m.toolCall.functionCalls) {
        const name = fc.name ?? '';
        // A knowledge lookup is announced after it runs, so the UI can name its sources.
        const lookup = name === 'search_knowledge';
        if (!lookup) this.emit('tool', { name, args: fc.args });
        const response = await runTool(name, (fc.args ?? {}) as Record<string, any>, {
          store: this.store,
          conversation: this.conversation,
          channel: this.ctx.channel,
          effects: {
            onHandoff: async (reason, urgency) => {
              this.emit('handoff', { reason, urgency });
              return (await this.effects.onHandoff?.(reason, urgency)) ?? false;
            },
            onEndCall: () => this.hangUpAfterPlayback(Date.now() + 15_000),
          },
        });
        if (lookup) {
          const titles = ((response.results ?? []) as { title: string }[]).map((r) => r.title);
          this.emit('tool', { name, args: fc.args, titles });
        }
        responses.push({ id: fc.id, name, response });
      }
      if (!this.closed) this.session?.sendToolResponse({ functionResponses: responses });
    }

    if (m.usageMetadata) this.addUsage(m.usageMetadata);
    if (m.goAway) {
      this.log.warn(`Server will close soon: conversation=${this.conversation.id} ${m.goAway.timeLeft}`);
      this.wrapUp();
    }
  }

  /** Called on the first audio of a reply. Measured on the server, so network delay is not included. */
  private recordLatency() {
    if (!this.awaitingReply) return;
    this.awaitingReply = false;
    const ms = Date.now() - this.lastSpeechAt;
    if (ms < 0 || ms > MAX_LATENCY_MS) return;
    (this.conversation.latencyMs ??= []).push(ms);
    this.store.saveConversation(this.conversation);
    this.emit('latency', { ms, afterTool: this.toolSinceSpeech });
  }

  /** Time limit or server shutting down: ask for a goodbye, then hang up. Runs once. */
  private wrapUp() {
    if (this.closed || this.wrappingUp) return;
    this.wrappingUp = true;
    this.session?.sendRealtimeInput({ text: 'Time limit reached: say a polite goodbye now.' });
    const deadline = Date.now() + 10_000;
    // Wait for the goodbye audio to start; with nothing queued the hang up would be immediate.
    setTimeout(() => this.hangUpAfterPlayback(deadline), 3000);
  }

  /** Lets the goodbye finish playing before hanging up. Stops waiting at `deadline`. */
  private hangUpAfterPlayback(deadline: number) {
    if (this.closed) return;
    const wait = Math.min(this.playsUntil + 800, deadline) - Date.now();
    if (wait > 0) {
      setTimeout(() => this.hangUpAfterPlayback(deadline), wait);
      return;
    }
    this.effects.onEndCall?.();
    void this.end();
  }

  private addUsage(u: NonNullable<LiveServerMessage['usageMetadata']>) {
    const usage = this.conversation.usage;
    const add = (details: { modality?: MediaModality; tokenCount?: number }[] | undefined, dir: 'In' | 'Out') => {
      for (const d of details ?? []) {
        const n = d.tokenCount ?? 0;
        if (d.modality === MediaModality.AUDIO) usage[`audio${dir}Tokens`] += n;
        else usage[`text${dir}Tokens`] += n;
      }
    };
    add(u.promptTokensDetails, 'In');
    add(u.responseTokensDetails, 'Out');
  }

  private flush(role: 'customer' | 'agent', suffix = '') {
    const text = this.pending[role].trim();
    if (!text) return;
    this.pending[role] = '';
    this.addLine(role, text + suffix);
  }

  private addLine(role: 'customer' | 'agent' | 'system', text: string) {
    this.conversation.transcript.push({ role, text, at: nowIso() });
    this.store.saveConversation(this.conversation);
  }

  /** Close the Gemini session, then summarise and price the call. Safe to call many times. */
  async end() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.limitTimer);
    this.flush('customer');
    this.flush('agent');
    try {
      this.session?.close();
    } catch {
      /* already closed */
    }
    const c = this.conversation;
    c.endedAt = nowIso();
    c.durationSec = Math.round((Date.parse(c.endedAt) - Date.parse(c.startedAt)) / 1000);
    this.addLine('system', 'Call ended');
    this.emit('ended', c);
    await this.summaries.finalize(c);
  }
}
