import { metrics } from '../metrics';
import { Conversation } from '../store/types';
import { latencyStats } from './economics';

/** Prometheus text format (version 0.0.4) for GET /api/metrics. Counts only, no names or numbers. */
export function renderMetrics(input: { activeCalls: number; conversations: Conversation[]; uptimeSec: number }): string {
  const out: string[] = [];
  const add = (name: string, type: 'gauge' | 'counter', help: string, samples: [string, number][]) => {
    if (!samples.length) return;
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [labels, value] of samples) out.push(`${name}${labels} ${value}`);
  };

  add('vanidesk_uptime_seconds', 'gauge', 'Seconds since the server started.', [['', input.uptimeSec]]);
  add('vanidesk_active_calls', 'gauge', 'Voice calls in progress.', [['', input.activeCalls]]);
  add(
    'vanidesk_failures_total',
    'counter',
    'Failures since the server started, by type.',
    Object.entries(metrics.snapshot().counts).map(([t, n]) => [`{type="${t}"}`, n]),
  );
  add(
    'vanidesk_http_requests_total',
    'counter',
    'HTTP requests since the server started, by status class.',
    Object.entries(metrics.requests()).map(([c, n]) => [`{class="${c}"}`, n]),
  );

  const byChannel = new Map<string, number>();
  for (const c of input.conversations) byChannel.set(c.channel, (byChannel.get(c.channel) ?? 0) + 1);
  add('vanidesk_conversations', 'gauge', 'Saved conversations, by channel.', [...byChannel].map(([c, n]) => [`{channel="${c}"}`, n]));

  const latency: [string, number][] = [];
  for (const [kind, isChat] of [['voice', false], ['whatsapp', true]] as const) {
    const { avgMs, p90Ms } = latencyStats(
      input.conversations.filter((c) => (c.channel === 'whatsapp') === isChat).flatMap((c) => c.latencyMs ?? []),
    );
    if (avgMs !== null) latency.push([`{kind="${kind}",stat="avg"}`, avgMs], [`{kind="${kind}",stat="p90"}`, p90Ms!]);
  }
  add('vanidesk_reply_latency_ms', 'gauge', 'Reply time over saved conversations. Voice: end of speech to first audio. WhatsApp: message to reply.', latency);

  return out.join('\n') + '\n';
}
