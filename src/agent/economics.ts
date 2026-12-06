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
      // Live text tokens (prompt, tools)
      (u.textInTokens * p.liveInputPerMTokText + u.textOutTokens * p.liveOutputPerMTokText) / M
    : (u.textInTokens * p.textInputPerMTok + u.textOutTokens * p.textOutputPerMTok) / M;
  // The summary runs on the cheap text model for every channel.
  const summary = ((u.summaryInTokens ?? 0) * p.textInputPerMTok + (u.summaryOutTokens ?? 0) * p.textOutputPerMTok) / M;
  const minutes = c.channel === 'phone' ? Math.ceil((c.durationSec ?? 0) / 60) : 0;
  return round(ai + summary + minutes * p.telephonyPerMinUsd, 5);
}

/** Average and 90th percentile (nearest rank). Null when there is no data. */
export function latencyStats(values: number[]): { avgMs: number | null; p90Ms: number | null } {
  if (!values.length) return { avgMs: null, p90Ms: null };
  const sorted = [...values].sort((a, b) => a - b);
  return {
    avgMs: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    p90Ms: sorted[Math.ceil(sorted.length * 0.9) - 1],
  };
}

export interface EconomicsReport {
  measured: {
    avgLatencyMs: number | null;
    p90LatencyMs: number | null;
    voiceCalls: number;
    chats: number;
    avgVoiceCallMin: number;
    avgCostPerVoiceCallInr: number;
    avgCostPerChatInr: number;
    avgCostPerVoiceMinInr: number;
    /** Voice and WhatsApp conversations whose summary says resolved or not. Null when there are none. */
    resolutionRatePct: number | null;
    costPerResolvedInr: number | null;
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
  /** The same month, with the desk staffed by people day and night. */
  allDay: { humanInr: number; aiInr: number; savingInr: number; savingPct: number };
  assumptions: Record<string, number | string>;
}

/**
 * Compares the AI front desk to a human receptionist.
 * Uses real measured usage once 3 calls exist; otherwise a planning model built
 * from token use measured on test calls. Both include telephony.
 */
export function economicsReport(conversations: Conversation[], p = config.pricing): EconomicsReport {
  const spoke = (c: Conversation) => c.transcript.some((l) => l.role !== 'system');
  const voice = conversations.filter((c) => c.channel !== 'whatsapp' && c.endedAt && c.costUsd !== undefined && spoke(c));
  const chats = conversations.filter((c) => c.channel === 'whatsapp' && c.costUsd !== undefined);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const avg = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);

  const voiceMin = voice.map((c) => Math.max((c.durationSec ?? 0) / 60, 0.25));
  // The plan is a phone desk, so calls without a phone line (browser) get the telephony rate added.
  const deskCost = (c: Conversation) =>
    (c.costUsd ?? 0) + (c.channel === 'browser' ? Math.max((c.durationSec ?? 0) / 60, 0.25) * p.telephonyPerMinUsd : 0);
  const voiceCost = voice.map(deskCost);
  // Summaries without a `resolved` value are left out: we do not know how they ended.
  const judged = conversations.filter((c) => typeof c.summary?.resolved === 'boolean');
  const resolved = judged.filter((c) => c.summary?.resolved).length;
  const measuredPerMinUsd = sum(voiceMin) ? sum(voiceCost) / sum(voiceMin) : 0;
  const modelPerMinUsd = modelCostPerMinuteUsd(p);
  const perMinUsd = voice.length >= 3 ? measuredPerMinUsd : modelPerMinUsd;
  const avgCallMin = voice.length >= 3 ? avg(voiceMin) : 2.5;

  const calls = p.receptionistCallsPerMonth;
  const aiCostInr = calls * avgCallMin * perMinUsd * p.usdToInr;
  const human = p.receptionistMonthlyInr;
  const allDayHuman = human * p.receptionistShifts24x7;
  const latency = latencyStats(conversations.filter((c) => c.channel !== 'whatsapp').flatMap((c) => c.latencyMs ?? []));

  return {
    measured: {
      avgLatencyMs: latency.avgMs,
      p90LatencyMs: latency.p90Ms,
      voiceCalls: voice.length,
      chats: chats.length,
      avgVoiceCallMin: round(avg(voiceMin), 2),
      avgCostPerVoiceCallInr: round(avg(voiceCost) * p.usdToInr, 2),
      avgCostPerChatInr: round(avg(chats.map((c) => c.costUsd ?? 0)) * p.usdToInr, 3),
      avgCostPerVoiceMinInr: round(measuredPerMinUsd * p.usdToInr, 2),
      resolutionRatePct: judged.length ? Math.round((resolved / judged.length) * 100) : null,
      // All their cost, including the unresolved ones, shared over the resolved ones.
      costPerResolvedInr: resolved ? round((sum(judged.map(deskCost)) * p.usdToInr) / resolved, 2) : null,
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
    allDay: {
      humanInr: allDayHuman,
      aiInr: Math.round(aiCostInr),
      savingInr: Math.round(allDayHuman - aiCostInr),
      savingPct: allDayHuman ? Math.round(((allDayHuman - aiCostInr) / allDayHuman) * 100) : 0,
    },
    assumptions: {
      receptionistShifts24x7: p.receptionistShifts24x7,
      source: voice.length >= 3 ? 'measured from your calls' : 'planning model (fewer than 3 calls recorded)',
      costPerMinInr: round(perMinUsd * p.usdToInr, 2),
      modelCostPerMinInr: round(modelPerMinUsd * p.usdToInr, 2),
      usdToInr: p.usdToInr,
      receptionistMonthlyInr: human,
      receptionistCallsPerMonth: calls,
      note: 'Human cost excludes leave, training and the after-hours calls one receptionist cannot take.',
    },
  };
}

/**
 * Tokens per call minute, measured on 4 browser test calls (4.8 min, Dec 2026).
 * The Live API bills the whole context again on every turn, so this is far
 * above the raw 25 audio tokens per second.
 */
const TOKENS_PER_MIN = { audioIn: 8650, audioOut: 1030, textIn: 12270, textOut: 80 };

export function modelCostPerMinuteUsd(p = config.pricing): number {
  const t = TOKENS_PER_MIN;
  return (
    (t.audioIn * p.liveInputPerMTokAudio +
      t.audioOut * p.liveOutputPerMTokAudio +
      t.textIn * p.liveInputPerMTokText +
      t.textOut * p.liveOutputPerMTokText) / M +
    p.telephonyPerMinUsd
  );
}

function round(n: number, d: number) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
