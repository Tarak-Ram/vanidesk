import { config } from '../config';
import { Conversation, FollowUp } from '../store/types';
import { latencyStats } from './economics';

export interface Count {
  label: string;
  count: number;
}

export interface Insights {
  conversations: number;
  intents: Count[];
  languages: Count[];
  sentiment: Count[];
  handoffRatePct: number;
  followUpReasons: Count[];
  /** Hour of day (0–23) in the business time zone with the most conversations. */
  busiestHour: { hour: number; count: number } | null;
  avgLatencyMs: number | null;
}

/**
 * Counts labels, most common first. Intent and language are text written by the model,
 * and this output is public, so digits are removed: no phone number can get through.
 */
function tally(values: (string | undefined)[]): Count[] {
  const by = new Map<string, number>();
  for (const v of values) {
    const label = v?.toLowerCase().replace(/[\d+]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (label) by.set(label, (by.get(label) ?? 0) + 1);
  }
  return [...by].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Recurring themes across conversations. Counts only: no names, numbers or transcript text. */
export function insights(conversations: Conversation[], followUps: FollowUp[] = [], timezone = config.timezone): Insights {
  // Calls where nobody said anything would distort the rates.
  const talked = conversations.filter((c) => c.transcript.some((l) => l.role !== 'system'));
  const hourFormat = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' });
  const byHour = new Array<number>(24).fill(0);
  for (const c of talked) byHour[Number(hourFormat.format(new Date(c.startedAt)))]++;
  const peak = Math.max(...byHour);

  return {
    conversations: talked.length,
    intents: tally(talked.map((c) => c.summary?.intent)).slice(0, 6),
    languages: tally(talked.map((c) => c.summary?.language)),
    sentiment: tally(talked.map((c) => c.summary?.sentiment)),
    handoffRatePct: talked.length ? Math.round((talked.filter((c) => c.handoff).length / talked.length) * 100) : 0,
    followUpReasons: tally(followUps.map((f) => f.reason)),
    busiestHour: peak ? { hour: byHour.indexOf(peak), count: peak } : null,
    avgLatencyMs: latencyStats(talked.filter((c) => c.channel !== 'whatsapp').flatMap((c) => c.latencyMs ?? [])).avgMs,
  };
}
