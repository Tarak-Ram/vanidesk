import { describe, it, expect, beforeAll, vi } from 'vitest';
// Hoisted so it runs before config is imported; otherwise tests write to data/db.json.
vi.hoisted(() => {
  process.env.DATA_FILE = 'dist/test-db.json';
});

import { rmSync } from 'fs';
import { geminiToTwilio, mulawToPcm16, pcm16ToMulaw, resample, twilioToGemini } from '../src/audio/codec';
import { freeSlots } from '../src/store/time';
import { defaultBusiness } from '../src/store/default-business';
import { StoreService } from '../src/store/store.service';
import { runTool } from '../src/agent/tools';
import { economicsReport, estimateCostUsd } from '../src/agent/economics';
import { buildSystemPrompt } from '../src/agent/prompt';
import { config } from '../src/config';

beforeAll(() => rmSync('dist/test-db.json', { force: true }));

describe('audio codec', () => {
  it('μ-law round trip keeps speech-level samples close', () => {
    const pcm = Int16Array.from([0, 100, -100, 1000, -1000, 8000, -8000, 30000, -30000]);
    const back = mulawToPcm16(pcm16ToMulaw(pcm));
    pcm.forEach((v, i) => expect(Math.abs(back[i] - v)).toBeLessThanOrEqual(Math.max(16, Math.abs(v) * 0.07)));
  });

  it('resamples 8k → 16k and 24k → 8k with the right lengths', () => {
    expect(resample(new Int16Array(160), 8000, 16000).length).toBe(320);
    expect(resample(new Int16Array(480), 24000, 8000).length).toBe(160);
  });

  it('converts a 20 ms Twilio frame to 640 bytes of 16 kHz PCM and back', () => {
    const frame = Buffer.alloc(160, 0xff).toString('base64'); // μ-law silence
    expect(twilioToGemini(frame).length).toBe(640);
    const pcm24 = Buffer.alloc(960); // 20 ms @ 24 kHz
    expect(Buffer.from(geminiToTwilio(pcm24), 'base64').length).toBe(160);
  });
});

describe('slots', () => {
  const now = { date: '2026-12-01', time: '09:00', weekday: 'Tuesday' };
  it('lists slots inside opening hours and skips taken ones', () => {
    const slots = freeSlots(defaultBusiness, '2026-12-02', [{ time: '10:30', durationMin: 60 }], 30, now);
    expect(slots[0]).toBe('10:00');
    expect(slots).not.toContain('10:30');
    expect(slots).not.toContain('11:00');
    expect(slots).toContain('11:30');
    expect(slots).toContain('16:30');
    expect(slots).not.toContain('13:30'); // closes 13:30
  });
  it('returns nothing on a closed day or in the past', () => {
    expect(freeSlots(defaultBusiness, '2026-12-06', [], 30, now)).toEqual([]); // Sunday
    expect(freeSlots(defaultBusiness, '2026-11-30', [], 30, now)).toEqual([]);
  });
  it('a 60-minute service does not fit in the last 30 minutes', () => {
    const slots = freeSlots(defaultBusiness, '2026-12-05', [], 60, now); // Saturday 10:00-14:00
    expect(slots.at(-1)).toBe('13:00');
  });
});

describe('tools', () => {
  const store = new StoreService();
  const conversation = store.createConversation('phone', 'inbound', '+919876543210');
  const ctx = { store, conversation, channel: 'phone' as const };
  const future = new Date(Date.now() + 7 * 86400e3);
  // pick the next Wednesday so the clinic is open
  while (future.getUTCDay() !== 3) future.setUTCDate(future.getUTCDate() + 1);
  const date = future.toISOString().slice(0, 10);

  it('books, blocks the slot, reschedules and cancels', async () => {
    const avail: any = await runTool('check_availability', { date, service: 'cleaning' }, ctx);
    expect(avail.free_times[0]).toBe('10:00');

    const booked: any = await runTool('book_appointment', { customer_name: 'Ravi', service: 'Teeth cleaning', date, time: '10:00' }, ctx);
    expect(booked.ok).toBe(true);
    expect(store.getBooking(booked.booking_id)?.phone).toBe('9876543210');

    const again: any = await runTool('book_appointment', { customer_name: 'Sita', service: 'consultation', date, time: '10:00' }, ctx);
    expect(again.error).toMatch(/not free/);

    const found: any = await runTool('find_booking', {}, ctx);
    expect(found.bookings[0].booking_id).toBe(booked.booking_id);

    const moved: any = await runTool('reschedule_appointment', { booking_id: booked.booking_id, date, time: '17:00' }, ctx);
    expect(moved.ok).toBe(true);
    expect(store.getBooking(booked.booking_id)?.time).toBe('17:00');

    const cancelled: any = await runTool('cancel_appointment', { booking_id: booked.booking_id }, ctx);
    expect(cancelled.ok).toBe(true);
    expect(conversation.toolCalls.length).toBe(6);
  });

  it('handoff without a staff line creates a follow-up', async () => {
    const r: any = await runTool('transfer_to_human', { reason: 'severe tooth pain', urgency: 'high' }, { ...ctx, effects: { onHandoff: () => false } });
    expect(r.status).toMatch(/call back/);
    expect(conversation.handoff?.urgency).toBe('high');
    expect(store.listFollowUps().some((f) => f.reason === 'handoff')).toBe(true);
  });

  it('rejects unknown services', async () => {
    const r: any = await runTool('book_appointment', { customer_name: 'X', service: 'haircut', date, time: '10:00' }, ctx);
    expect(r.error).toMatch(/Unknown service/);
  });

  it('maps spoken service names and rejects an impossible date', async () => {
    const r: any = await runTool('book_appointment', { customer_name: 'Ravi', service: 'tooth cleaning', date, time: '11:00' }, ctx);
    expect(r.service).toBe('Teeth cleaning');
    const bad: any = await runTool('check_availability', { date: '2027-02-30' }, ctx);
    expect(bad.error).toMatch(/Invalid date/);
  });
});

describe('economics', () => {
  it('prices a phone call and beats a receptionist', () => {
    const store = new StoreService();
    const c = store.createConversation('phone', 'inbound');
    c.durationSec = 150;
    c.endedAt = new Date().toISOString();
    c.usage = { audioInTokens: 9000, audioOutTokens: 1500, textInTokens: 4000, textOutTokens: 200 };
    const usd = estimateCostUsd(c);
    expect(usd).toBeGreaterThan(0);
    expect(usd).toBeLessThan(0.1);
    const r = economicsReport([c]);
    expect(r.monthly.aiCostInr).toBeLessThan(r.monthly.receptionistCostInr);
  });

  it('adds telephony to browser calls when projecting a phone desk', () => {
    const store = new StoreService();
    const calls = [1, 2, 3].map(() => {
      const c = store.createConversation('browser', 'inbound');
      c.durationSec = 60;
      c.endedAt = new Date().toISOString();
      c.costUsd = 0.05;
      c.transcript.push({ role: 'agent', text: 'hi', at: c.endedAt });
      return c;
    });
    const p = { ...config.pricing, telephonyPerMinUsd: 0.01, usdToInr: 100 };
    expect(economicsReport(calls, p).assumptions.costPerMinInr).toBe(6);
  });
});

describe('prompt', () => {
  it('includes business data, language rule and outbound reminder', () => {
    const p = buildSystemPrompt(defaultBusiness, {
      channel: 'phone',
      direction: 'outbound',
      purpose: 'reminder',
      booking: { id: 'VD1', customerName: 'Ravi', service: 'Consultation', date: '2026-12-03', time: '10:00' } as any,
    });
    expect(p).toContain('Sri Sai Dental Clinic');
    expect(p).toContain("customer's language");
    expect(p).toContain('remind Ravi');
    expect(p).toContain('transfer_to_human');
  });
});
