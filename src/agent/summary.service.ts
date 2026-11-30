import { Injectable, Logger } from '@nestjs/common';
import { Type } from '@google/genai';
import { config } from '../config';
import { StoreService } from '../store/store.service';
import { Conversation, ConversationSummary } from '../store/types';
import { GeminiService } from './gemini.service';
import { estimateCostUsd } from './economics';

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
      c.summary = await this.summarize(c);
    } catch (e) {
      this.log.warn(`Summary failed: ${e}`);
    }
    c.costUsd = estimateCostUsd(c);
    this.store.saveConversation(c);
  }

  private async summarize(c: Conversation): Promise<ConversationSummary | undefined> {
    const lines = c.transcript.filter((l) => l.role !== 'system');
    if (!lines.length) return undefined;
    const text = lines.map((l) => `${l.role}: ${l.text}`).join('\n');
    const tools = c.toolCalls.map((t) => `${t.name} → ${JSON.stringify(t.result)}`).join('\n');
    const res = await this.gemini.client.models.generateContent({
      model: config.gemini.textModel,
      contents: `Summarise this front-desk conversation for the business owner, in English.\n\nTRANSCRIPT:\n${text}\n\nACTIONS:\n${tools || 'none'}`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING, description: '1-2 sentences' },
            intent: { type: Type.STRING, description: 'e.g. booking, enquiry, reschedule, complaint' },
            outcome: { type: Type.STRING, description: 'what was done' },
            language: { type: Type.STRING },
            followUpNeeded: { type: Type.BOOLEAN },
          },
          required: ['summary', 'intent', 'outcome', 'language', 'followUpNeeded'],
        },
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
    const u = res.usageMetadata;
    c.usage.textInTokens += u?.promptTokenCount ?? 0;
    c.usage.textOutTokens += u?.candidatesTokenCount ?? 0;
    return JSON.parse(res.text ?? '{}') as ConversationSummary;
  }
}
