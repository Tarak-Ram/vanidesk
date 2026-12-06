/**
 * Counters kept in memory since the server started. They reset on restart, so read them
 * with `since`.
 *
 * Failure names: summary_failed, summary_timeout, live_connect_failed, live_connect_timeout,
 * live_error, whatsapp_failed, whatsapp_timeout, save_failed, busy_refused,
 * unhandled_rejection, uncaught_exception.
 */
const counts = new Map<string, number>();
const requests = new Map<string, number>();
let since = new Date();

export const metrics = {
  count(name: string) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  },
  snapshot() {
    return { since: since.toISOString(), counts: Object.fromEntries(counts) as Record<string, number> };
  },
  /** One finished HTTP request, counted by status class ("2xx", "4xx", ...). */
  request(status: number) {
    const cls = `${Math.floor(status / 100)}xx`;
    requests.set(cls, (requests.get(cls) ?? 0) + 1);
  },
  requests() {
    return Object.fromEntries(requests) as Record<string, number>;
  },
  /** For tests. */
  reset() {
    counts.clear();
    requests.clear();
    since = new Date();
  },
};
