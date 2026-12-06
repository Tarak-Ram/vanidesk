import { Injectable, Logger } from '@nestjs/common';
import { Type } from '@google/genai';
import { config } from '../config';
import { metrics } from '../metrics';
import { StoreService } from '../store/store.service';
import { Conversation, ConversationSummary } from '../store/types';
import { GeminiService } from './gemini.service';
import { estimateCostUsd } from './economics';
import { TimeoutError, withTimeout } from './timeout';

/** A hung summary call must not hold the call's cleanup open for ever. */
const SUMMARY_MS = 20_000;

@Injectable()
export class SummaryService {
  private readonly log = new Logger(SummaryService.name);

  constructor(
    private readonly gemini: GeminiService,
    private readonly store: StoreService,
  ) {}

  /** Adds an owner-friendly summary and a cost estimate to a finished conversation. */
  async finalize(c: Conversation) {
    try {
      c.summary = await withTimeout(this.summarize(c), SUMMARY_MS, 'Summary');
    } catch (e) {
      metrics.count(e instanceof TimeoutError ? 'summary_timeout' : 'summary_failed');
      this.log.warn(`Summary failed: conversation=${c.id} ${e}`);
    }
    c.costUsd = estimateCostUsd(c);
    this.store.saveConversation(c);
  }

  private async summarize(c: Conversation): Promise<ConversationSummary | undefined> {
    const lines = c.transcript.filter((l) => l.role !== 'system');
    if (!lines.length) return undefined;
    const text = lines.map((l) => `${l.role}: ${l.text}`).join('\n');
    const tools = c.toolCalls.map((t) => `${t.name} → ${JSON.stringify(t.result)}`).join('\n');
    const res = await this.gemini.textClient.models.generateContent({
      model: config.gemini.textModel,
      contents: `Summarise this front-desk conversation for the business owner, in English.\n\nTRANSCRIPT:\n${text}\n\nACTIONS:\n${tools || 'none'}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING, description: '1-2 sentences' },
            intent: { type: Type.STRING, description: 'one or two words, e.g. booking, enquiry, reschedule, complaint; never names or numbers' },
            outcome: { type: Type.STRING, description: 'what was done' },
            language: { type: Type.STRING },
            followUpNeeded: { type: Type.BOOLEAN },
            sentiment: { type: Type.STRING, enum: ['positive', 'neutral', 'negative'], description: "the customer's mood" },
            resolved: {
              type: Type.BOOLEAN,
              description:
                "true if the customer's request was completed without needing staff (booking made, question answered); false if it was handed off, needs a call-back or was left unfinished",
            },
          },
          required: ['summary', 'intent', 'outcome', 'language', 'followUpNeeded', 'sentiment', 'resolved'],
        },
      },
    });
    const u = res.usageMetadata;
    c.usage.summaryInTokens = (c.usage.summaryInTokens ?? 0) + (u?.promptTokenCount ?? 0);
    c.usage.summaryOutTokens = (c.usage.summaryOutTokens ?? 0) + (u?.candidatesTokenCount ?? 0);
    return JSON.parse(res.text ?? '{}') as ConversationSummary;
  }
}
