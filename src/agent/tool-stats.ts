import { Conversation } from '../store/types';

/** Counts tool calls across saved conversations. A call failed if its result has an `error`. */
export function toolStats(conversations: Conversation[]) {
  const by = new Map<string, { calls: number; errors: number; totalMs: number; timed: number; lastError?: string; lastAt: string }>();
  for (const call of conversations.flatMap((c) => c.toolCalls)) {
    const s = by.get(call.name) ?? { calls: 0, errors: 0, totalMs: 0, timed: 0, lastAt: '' };
    const error = (call.result as { error?: string } | undefined)?.error;
    const newest = call.at >= s.lastAt;
    s.calls++;
    if (error) {
      s.errors++;
      if (newest || !s.lastError) s.lastError = error;
    }
    if (call.ms !== undefined) {
      s.totalMs += call.ms;
      s.timed++;
    }
    if (newest) s.lastAt = call.at;
    by.set(call.name, s);
  }
  return [...by].map(([tool, { totalMs, timed, ...s }]) => ({ tool, ...s, avgMs: timed ? Math.round(totalMs / timed) : null }));
}
