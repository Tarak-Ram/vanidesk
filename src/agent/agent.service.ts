import { Injectable, Logger } from '@nestjs/common';
import { Content } from '@google/genai';
import { config } from '../config';
import { metrics } from '../metrics';
import { StoreService } from '../store/store.service';
import { Conversation } from '../store/types';
import { nowIso } from '../store/time';
import { GeminiService } from './gemini.service';
import { LiveAgentSession } from './live-session';
import { CallContext, buildSystemPrompt } from './prompt';
import { SummaryService } from './summary.service';
import { runTool, ToolEffects, toolDeclarations } from './tools';
import { estimateCostUsd } from './economics';

interface ChatThread {
  conversation: Conversation;
  history: Content[];
  lastAt: number;
}

const CHAT_IDLE_MS = 30 * 60 * 1000;
const MAX_HISTORY = 20;
/** Twilio gives up on the webhook after about 15 s. */
const CHAT_BUDGET_MS = 12_000;

class ChatTimeout extends Error {
  message = 'Chat time budget exceeded';
}

/** Rejects with ChatTimeout if `p` takes longer than `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new ChatTimeout()), ms)));
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

@Injectable()
export class AgentService {
  private readonly log = new Logger(AgentService.name);
  private readonly chats = new Map<string, ChatThread>();
  /** Last queued chat() per phone, so one customer's messages run one at a time. */
  private readonly chatQueue = new Map<string, Promise<unknown>>();
  private readonly live = new Set<LiveAgentSession>();

  constructor(
    private readonly gemini: GeminiService,
    private readonly store: StoreService,
    private readonly summaries: SummaryService,
  ) {
    // Close idle WhatsApp threads so they get a summary on the dashboard.
    setInterval(() => this.closeIdleChats(), 60_000).unref();
  }

  /** Start a real-time voice conversation (browser or phone). */
  async startVoice(ctx: CallContext, effects?: ToolEffects): Promise<LiveAgentSession> {
    if (this.live.size >= config.maxConcurrentCalls) {
      metrics.count('busy_refused');
      throw new Error('BUSY');
    }
    const s = new LiveAgentSession(this.gemini.client, this.store, this.summaries, ctx, effects);
    this.live.add(s);
    s.once('ended', () => this.live.delete(s));
    try {
      await s.start();
    } catch (e) {
      await s.end();
      throw e;
    }
    return s;
  }

  get activeVoiceSessions() {
    return this.live.size;
  }

  /**
   * One WhatsApp message in → one reply out.
   * Uses the cheap text model with function calling (no audio tokens).
   * Messages from the same phone wait for each other; different phones run in parallel.
   */
  chat(customerPhone: string, text: string): Promise<string> {
    const previous = this.chatQueue.get(customerPhone) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(() => this.chatTurn(customerPhone, text));
    this.chatQueue.set(customerPhone, run);
    const cleanUp = () => {
      if (this.chatQueue.get(customerPhone) === run) this.chatQueue.delete(customerPhone);
    };
    run.then(cleanUp, cleanUp);
    return run;
  }

  private async chatTurn(customerPhone: string, text: string): Promise<string> {
    let thread = this.chats.get(customerPhone);
    if (!thread || Date.now() - thread.lastAt > CHAT_IDLE_MS) {
      if (thread) await this.closeChat(customerPhone, thread);
      thread = { conversation: this.store.createConversation('whatsapp', 'inbound', customerPhone), history: [], lastAt: Date.now() };
      this.chats.set(customerPhone, thread);
    }
    thread.lastAt = Date.now();
    const c = thread.conversation;
    c.transcript.push({ role: 'customer', text, at: nowIso() });
    const before = thread.history.length;
    const startedAt = Date.now();
    thread.history.push({ role: 'user', parts: [{ text }] });

    const biz = this.store.getBusiness();
    const systemInstruction = buildSystemPrompt(biz, { channel: 'whatsapp', direction: 'inbound', customerPhone });
    let reply = '';
    const deadline = Date.now() + CHAT_BUDGET_MS;

    try {
      for (let step = 0; step < 5; step++) {
        const left = deadline - Date.now();
        if (left <= 0) throw new ChatTimeout();
        const res = await withTimeout(
          this.gemini.textClient.models.generateContent({
            model: config.gemini.textModel,
            contents: thread.history,
            config: {
              systemInstruction,
              tools: [{ functionDeclarations: toolDeclarations }],
              maxOutputTokens: 400,
            },
          }),
          left,
        );
        c.usage.textInTokens += res.usageMetadata?.promptTokenCount ?? 0;
        c.usage.textOutTokens += res.usageMetadata?.candidatesTokenCount ?? 0;

        const calls = res.functionCalls ?? [];
        const modelContent = res.candidates?.[0]?.content;
        if (modelContent) thread.history.push(modelContent);
        if (!calls.length) {
          reply = res.text?.trim() || '';
          // Only a real reply is timed; a failure or a time-out says nothing about reply speed.
          if (reply) (c.latencyMs ??= []).push(Date.now() - startedAt);
          break;
        }
        const responses = [];
        for (const fc of calls) {
          const response = await runTool(fc.name ?? '', (fc.args ?? {}) as Record<string, any>, {
            store: this.store,
            conversation: c,
            channel: 'whatsapp',
            effects: { onHandoff: () => false },
          });
          responses.push({ functionResponse: { id: fc.id, name: fc.name, response } });
        }
        thread.history.push({ role: 'user', parts: responses });
      }
    } catch (e) {
      // Drop this whole turn: a function call left without its response breaks every later message.
      thread.history.length = before;
      this.log.error(`WhatsApp reply failed: conversation=${c.id} ${e}`);
      metrics.count(e instanceof ChatTimeout ? 'whatsapp_timeout' : 'whatsapp_failed');
      if (e instanceof ChatTimeout) reply = 'Sorry, that took too long. Please send your message again.';
    }

    if (!reply) reply = 'Sorry, I could not process that. Our staff will get back to you shortly.';
    c.transcript.push({ role: 'agent', text: reply, at: nowIso() });
    // Keep history short = fewer tokens per message. Never cut between a call and its response.
    const startsClean = () => {
      const h = thread!.history[0];
      return !h || (h.role === 'user' && !!h.parts?.some((p) => p.text));
    };
    while (thread.history.length > MAX_HISTORY || !startsClean()) thread.history.shift();
    c.costUsd = estimateCostUsd(c);
    this.store.saveConversation(c);
    return reply;
  }

  private async closeIdleChats() {
    for (const [phone, t] of this.chats) {
      if (Date.now() - t.lastAt > CHAT_IDLE_MS) await this.closeChat(phone, t);
    }
  }

  private async closeChat(phone: string, t: ChatThread) {
    this.chats.delete(phone);
    const c = t.conversation;
    c.endedAt = nowIso();
    c.durationSec = Math.round((Date.parse(c.endedAt) - Date.parse(c.startedAt)) / 1000);
    await this.summaries.finalize(c);
  }
}
