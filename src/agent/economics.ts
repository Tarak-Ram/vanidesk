import { config } from '../config';
import { Conversation } from '../store/types';

const M = 1_000_000;

/** AI + telephony cost of one conversation in USD, from measured token usage. */
export function estimateCostUsd(c: Conversation, p = config.pricing): number {
  const u = c.usage;
  const isVoice = c.channel !== 'whatsapp';
  const ai = isVoice
    ? (u.audioInTokens * p.liveInputPerMTokAudio +
        u.audioOutTokens * p.liveOutputPerMTokAudio) / M +
      // Live text tokens (prompt, tools) + summary call on the cheap text model
      (u.textInTokens * p.liveInputPerMTokText + u.textOutTokens * p.liveOutputPerMTokText) / M
    : (u.textInTokens * p.textInputPerMTok + u.textOutTokens * p.textOutputPerMTok) / M;
  const minutes = c.channel === 'phone' ? Math.ceil((c.durationSec ?? 0) / 60) : 0;
  return round(ai + minutes * p.telephonyPerMinUsd, 5);
}

export interface EconomicsReport {
  measured: {
    voiceCalls: number;
    chats: number;
    avgVoiceCallMin: number;
    avgCostPerVoiceCallInr: number;
    avgCostPerChatInr: number;
    avgCostPerVoiceMinInr: number;
  };
  /** Planning model: what one month costs at the receptionist's call volume. */
  monthly: {
    calls: number;
    avgCallMin: number;
    aiCostInr: number;
    receptionistCostInr: number;
    savingInr: number;
    savingPct: number;
    costPerCallAiInr: number;
    costPerCallHumanInr: number;
  };
  assumptions: Record<string, number | string>;
}

/**
 * Compares the AI front desk to a human receptionist.
 * Uses real measured usage when calls exist; otherwise falls back to a model:
 * audio ≈ 25 tokens/sec, the caller speaks ~50% and the agent ~40% of the call,
 * and each turn re-reads context (×3 multiplier on input as a safe overestimate).
 */
export function economicsReport(conversations: Conversation[], p = config.pricing): EconomicsReport {
  const spoke = (c: Conversation) => c.transcript.some((l) => l.role !== 'system');
  const voice = conversations.filter((c) => c.channel !== 'whatsapp' && c.endedAt && c.costUsd !== undefined && spoke(c));
  const chats = conversations.filter((c) => c.channel === 'whatsapp' && c.costUsd !== undefined);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);

  const voiceMin = voice.map((c) => Math.max((c.durationSec ?? 0) / 60, 0.25));
  const voiceCost = voice.map((c) => c.costUsd ?? 0);
  const measuredPerMinUsd = sum(voiceMin) ? sum(voiceCost) / sum(voiceMin) : 0;
  const modelPerMinUsd = modelCostPerMinuteUsd(p);
  const perMinUsd = voice.length >= 3 ? measuredPerMinUsd : modelPerMinUsd;
  const avgCallMin = voice.length >= 3 ? avg(voiceMin) : 2.5;

  const calls = p.receptionistCallsPerMonth;
  const aiCostInr = calls * avgCallMin * perMinUsd * p.usdToInr;
  const human = p.receptionistMonthlyInr;

  return {
    measured: {
      voiceCalls: voice.length,
      chats: chats.length,
      avgVoiceCallMin: round(avg(voiceMin), 2),
      avgCostPerVoiceCallInr: round(avg(voiceCost) * p.usdToInr, 2),
      avgCostPerChatInr: round(avg(chats.map((c) => c.costUsd ?? 0)) * p.usdToInr, 3),
      avgCostPerVoiceMinInr: round(measuredPerMinUsd * p.usdToInr, 2),
    },
    monthly: {
      calls,
      avgCallMin: round(avgCallMin, 2),
      aiCostInr: Math.round(aiCostInr),
      receptionistCostInr: human,
      savingInr: Math.round(human - aiCostInr),
      savingPct: Math.round(((human - aiCostInr) / human) * 100),
      costPerCallAiInr: round(aiCostInr / calls, 2),
      costPerCallHumanInr: round(human / calls, 2),
    },
    assumptions: {
      source: voice.length >= 3 ? 'measured from your calls' : 'planning model (fewer than 3 calls recorded)',
      modelCostPerMinInr: round(modelPerMinUsd * p.usdToInr, 2),
      usdToInr: p.usdToInr,
      receptionistMonthlyInr: human,
      receptionistCallsPerMonth: calls,
      note: 'Human cost excludes leave, training and the after-hours calls one receptionist cannot take.',
    },
  };
}

export function modelCostPerMinuteUsd(p = config.pricing): number {
  const tokPerMin = 25 * 60;
  const audioIn = tokPerMin * 0.5 * 3; // caller audio, re-read as context
  const audioOut = tokPerMin * 0.4;
  const textIn = 1500; // system prompt + tool results per minute (rough)
  return (
    (audioIn * p.liveInputPerMTokAudio + audioOut * p.liveOutputPerMTokAudio + textIn * p.liveInputPerMTokText) / M +
    p.telephonyPerMinUsd
  );
}

function round(n: number, d: number) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
