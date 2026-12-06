export interface Faq {
  q: string;
  a: string;
}

export interface KnowledgeEntry {
  title: string;
  text: string;
}

export interface Service {
  name: string;
  durationMin: number;
  priceInr?: number;
}

export interface BusinessProfile {
  name: string;
  type: string;
  address: string;
  /** e.g. { mon: ["10:00","13:00","16:00","20:00"] } — pairs of open/close times. Missing day = closed. */
  hours: Record<string, string[]>;
  slotMinutes: number;
  services: Service[];
  faqs: Faq[];
  languages: string[];
  greeting: string;
  /** Extra rules the owner wants the agent to follow. */
  policies: string[];
  /** Longer reference text, searched on demand so it does not sit in every prompt. */
  knowledge?: KnowledgeEntry[];
}

export type BookingStatus = 'booked' | 'rescheduled' | 'cancelled';

export interface Booking {
  id: string;
  customerName: string;
  phone?: string;
  service: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  status: BookingStatus;
  language?: string;
  source: Channel;
  createdAt: string;
  updatedAt: string;
}

export type Channel = 'browser' | 'phone' | 'whatsapp';

export interface TranscriptLine {
  role: 'customer' | 'agent' | 'system';
  text: string;
  at: string;
}

export interface Usage {
  audioInTokens: number;
  audioOutTokens: number;
  textInTokens: number;
  textOutTokens: number;
  /** Post-call summary, on the text model. Missing in data saved before these fields existed. */
  summaryInTokens?: number;
  summaryOutTokens?: number;
}

export interface ConversationSummary {
  summary: string;
  intent: string;
  outcome: string;
  language: string;
  followUpNeeded: boolean;
  // Missing on summaries saved before these fields existed.
  sentiment?: 'positive' | 'neutral' | 'negative';
  resolved?: boolean;
}

export interface Conversation {
  id: string;
  channel: Channel;
  direction: 'inbound' | 'outbound';
  customerPhone?: string;
  startedAt: string;
  endedAt?: string;
  durationSec?: number;
  transcript: TranscriptLine[];
  toolCalls: { name: string; args: unknown; result: unknown; at: string; ms?: number }[];
  handoff?: { reason: string; urgency: string; at: string; transferred: boolean };
  usage: Usage;
  /**
   * One value per turn, in ms. Voice: end of the caller's speech to the first reply audio.
   * WhatsApp: message received to reply ready (model and tools). Missing on older data.
   */
  latencyMs?: number[];
  costUsd?: number;
  summary?: ConversationSummary;
}

export interface FollowUp {
  id: string;
  name: string;
  phone?: string;
  message: string;
  reason: 'message' | 'handoff';
  done: boolean;
  createdAt: string;
  conversationId?: string;
}

export interface Db {
  business: BusinessProfile;
  bookings: Booking[];
  conversations: Conversation[];
  followUps: FollowUp[];
}
