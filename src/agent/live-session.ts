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
import { StoreService } from '../store/store.service';
import { Conversation } from '../store/types';
import { nowIso } from '../store/time';
import { buildSystemPrompt, CallContext, kickoffMessage } from './prompt';
import { endCallDeclaration, runTool, ToolEffects, toolDeclarations } from './tools';
import { SummaryService } from './summary.service';

/**
 * One live voice conversation with Gemini.
 *
 * Events:
 *  - 'audio'        (pcm16 24 kHz mono Buffer)  → play to the caller
 *  - 'interrupted'  ()                          → caller barged in: drop any queued audio NOW
 *  - 'transcript'   ({role, text})              → live captions for the UI
 *  - 'handoff'      ({reason, urgency})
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
    this.session = await this.ai.live.connect({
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
        onmessage: (m) => this.onMessage(m).catch((e) => this.log.error(e)),
        onerror: (e) => this.log.error(`Gemini Live error: ${e?.message ?? e}`),
        onclose: (e) => {
          this.log.log(`Gemini Live closed: ${e?.reason ?? ''}`);
          void this.end();
        },
      },
    });
    this.addLine('system', `Call started (${this.ctx.channel}, ${this.ctx.direction})`);
    this.session.sendRealtimeInput({ text: kickoffMessage(biz, this.ctx) });
  }

  /** Feed caller audio: PCM16 mono 16 kHz. */
  sendAudio(pcm16k: Buffer) {
    if (this.closed || !this.session) return;
    this.session.sendRealtimeInput({ audio: { data: pcm16k.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
  }

  /** Type a message into the call (handy for demos and testing). */
  sendText(text: string) {
    if (this.closed || !this.session) return;
    this.addLine('customer', text);
    this.session.sendRealtimeInput({ text });
  }

  private async onMessage(m: LiveServerMessage) {
    const sc = m.serverContent;
    if (sc?.interrupted) {
      this.flush('agent', ' …[interrupted]');
      this.playsUntil = 0;
      this.emit('interrupted');
    }
    for (const part of sc?.modelTurn?.parts ?? []) {
      if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/')) {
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
      this.flush('customer');
      this.flush('agent');
    }

    if (m.toolCall?.functionCalls?.length) {
      this.flush('customer');
      const responses = [];
      for (const fc of m.toolCall.functionCalls) {
        const name = fc.name ?? '';
        this.emit('tool', { name, args: fc.args });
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
        responses.push({ id: fc.id, name, response });
      }
      if (!this.closed) this.session?.sendToolResponse({ functionResponses: responses });
    }

    if (m.usageMetadata) this.addUsage(m.usageMetadata);
    if (m.goAway) this.log.warn(`Server will close soon: ${m.goAway.timeLeft}`);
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
