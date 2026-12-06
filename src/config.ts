import 'dotenv/config';
import { randomBytes } from 'crypto';

function num(name: string, fallback: number): number {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : Number(v);
}

// Vertex AI (Gemini Enterprise) is opt-in; without it the app uses an AI Studio API key.
const vertex = process.env.GOOGLE_GENAI_USE_VERTEXAI === 'true';

export const config = {
  port: num('PORT', 8080),
  /** Public base URL, e.g. https://vanidesk-xyz.a.run.app or your ngrok URL. Needed for Twilio. */
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  timezone: process.env.BUSINESS_TIMEZONE || 'Asia/Kolkata',
  dataFile: process.env.DATA_FILE || 'data/db.json',

  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    vertex,
    project: process.env.GOOGLE_CLOUD_PROJECT || '',
    /** Live API region. */
    location: process.env.GOOGLE_CLOUD_LOCATION || 'asia-south1',
    /** Region for the text model (WhatsApp, summaries). */
    textLocation: process.env.GOOGLE_CLOUD_TEXT_LOCATION || 'global',
    /** Real-time voice model (Gemini Live API). */
    liveModel: process.env.GEMINI_LIVE_MODEL || (vertex ? 'gemini-3.8-live' : 'gemini-3.1-flash-live-preview'),
    /** Cheap text model for WhatsApp replies and call summaries. */
    textModel: process.env.GEMINI_TEXT_MODEL || 'gemini-3.5-flash-lite',
    voiceName: process.env.GEMINI_VOICE || 'Kore',
    /** Voice activity detection tuning — helps barge-in on noisy phone lines. */
    vadSilenceMs: num('VAD_SILENCE_MS', 600),
    vadPrefixPaddingMs: num('VAD_PREFIX_PADDING_MS', 200),
    vadStartSensitivity: (process.env.VAD_START_SENSITIVITY || 'LOW') as 'LOW' | 'HIGH',
    vadEndSensitivity: (process.env.VAD_END_SENSITIVITY || 'HIGH') as 'LOW' | 'HIGH',
  },

  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID || '',
    authToken: process.env.TWILIO_AUTH_TOKEN || '',
    phoneNumber: process.env.TWILIO_PHONE_NUMBER || '',
    // On unless explicitly switched off for local testing.
    validateSignature: process.env.TWILIO_VALIDATE_SIGNATURE !== 'false',
  },

  /** Required for dashboard writes (header X-Demo-Pin). Production refuses writes without it. */
  demoPin: process.env.DEMO_PIN || '',

  /** Cost guards for voice: calls at the same time, and the longest one call may run. */
  maxConcurrentCalls: num('MAX_CONCURRENT_CALLS', 3),
  maxCallSeconds: num('MAX_CALL_SECONDS', 300),
  /** Shared secret sent in our TwiML and checked on /ws/twilio. Random per process if not set. */
  streamToken: process.env.STREAM_TOKEN || randomBytes(16).toString('hex'),

  /** Owner / staff phone for human handoff (E.164, e.g. +9198xxxxxxx). */
  handoffPhone: process.env.HANDOFF_PHONE || '',

  /**
   * Unit economics — USD rates. Defaults are the published paid-tier prices for
   * Gemini 3.1 / 3.8 Live and 3.5 Flash-Lite (https://ai.google.dev/gemini-api/docs/pricing,
   * read Dec 2026). Telephony is an assumption (~₹0.4/min); check your provider. Override in .env.
   */
  pricing: {
    liveInputPerMTokAudio: num('PRICE_LIVE_IN_AUDIO_PER_MTOK', 3),
    liveOutputPerMTokAudio: num('PRICE_LIVE_OUT_AUDIO_PER_MTOK', 12),
    liveInputPerMTokText: num('PRICE_LIVE_IN_TEXT_PER_MTOK', 0.75),
    liveOutputPerMTokText: num('PRICE_LIVE_OUT_TEXT_PER_MTOK', 4.5),
    textInputPerMTok: num('PRICE_TEXT_IN_PER_MTOK', 0.3),
    textOutputPerMTok: num('PRICE_TEXT_OUT_PER_MTOK', 2.5),
    telephonyPerMinUsd: num('PRICE_TELEPHONY_PER_MIN', 0.005),
    usdToInr: num('USD_TO_INR', 85),
    receptionistMonthlyInr: num('RECEPTIONIST_MONTHLY_INR', 18000),
    receptionistCallsPerMonth: num('RECEPTIONIST_CALLS_PER_MONTH', 1500),
    /** Shifts needed to cover a desk day and night with people. */
    receptionistShifts24x7: num('RECEPTIONIST_SHIFTS_24X7', 3),
  },
};

export type AppConfig = typeof config;
