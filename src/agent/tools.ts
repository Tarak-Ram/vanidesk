import { FunctionDeclaration, Type } from '@google/genai';
import { Logger } from '@nestjs/common';
import { searchKnowledge } from '../store/knowledge';
import { StoreService } from '../store/store.service';
import { Booking, Channel, Conversation } from '../store/types';
import { isValidDate, localNow, nowIso } from '../store/time';

const log = new Logger('Tools');

/** For tools that touch an existing booking. Only used to check ownership where there is no caller ID. */
const ownerPhone = { type: Type.STRING, description: 'Phone number used for the booking. Always pass it if the customer told you.' };

export const toolDeclarations: FunctionDeclaration[] = [
  {
    name: 'check_availability',
    description: 'Get free appointment start times for a date.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        date: { type: Type.STRING, description: 'Date as YYYY-MM-DD' },
        service: { type: Type.STRING, description: 'Service name, if known' },
      },
      required: ['date'],
    },
  },
  {
    name: 'book_appointment',
    description: 'Book an appointment after the customer confirmed all details.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customer_name: { type: Type.STRING },
        phone: { type: Type.STRING, description: '10-digit phone number' },
        service: { type: Type.STRING },
        date: { type: Type.STRING, description: 'YYYY-MM-DD' },
        time: { type: Type.STRING, description: 'HH:mm, 24-hour' },
        language: { type: Type.STRING, description: 'Language the customer is speaking' },
      },
      required: ['customer_name', 'service', 'date', 'time'],
    },
  },
  {
    name: 'find_booking',
    description: "Find the customer's own upcoming bookings by their phone number.",
    parameters: {
      type: Type.OBJECT,
      properties: { phone: ownerPhone },
    },
  },
  {
    name: 'reschedule_appointment',
    description: 'Move an existing booking to a new date and time.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        booking_id: { type: Type.STRING },
        date: { type: Type.STRING, description: 'YYYY-MM-DD' },
        time: { type: Type.STRING, description: 'HH:mm' },
        phone: ownerPhone,
      },
      required: ['booking_id', 'date', 'time'],
    },
  },
  {
    name: 'cancel_appointment',
    description: 'Cancel an existing booking.',
    parameters: {
      type: Type.OBJECT,
      properties: { booking_id: { type: Type.STRING }, phone: ownerPhone },
      required: ['booking_id'],
    },
  },
  {
    name: 'take_message',
    description: 'Save a message or call-back request for the staff.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING },
        phone: { type: Type.STRING },
        message: { type: Type.STRING },
      },
      required: ['message'],
    },
  },
  {
    name: 'search_knowledge',
    description:
      'Look up clinic information (aftercare, insurance, prices, doctors, directions, emergencies). Call it before answering any question not fully covered by the FAQs.',
    parameters: {
      type: Type.OBJECT,
      properties: { query: { type: Type.STRING, description: 'What to look up, as English keywords' } },
      required: ['query'],
    },
  },
  {
    name: 'transfer_to_human',
    description: 'Hand the conversation to a human staff member.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        reason: { type: Type.STRING, description: 'Short reason, in English' },
        urgency: { type: Type.STRING, enum: ['low', 'normal', 'high'] },
      },
      required: ['reason'],
    },
  },
];

export const endCallDeclaration: FunctionDeclaration = {
  name: 'end_call',
  description: 'Hang up after the goodbye, when the conversation is finished.',
  parameters: { type: Type.OBJECT, properties: {} },
};

export interface ToolEffects {
  /** Called when the agent wants a human. Returns true if a live transfer happened. */
  onHandoff?: (reason: string, urgency: string) => Promise<boolean> | boolean;
  onEndCall?: () => void;
}

/** Runs a tool call against the store. Always returns a plain object for the model. */
export async function runTool(
  name: string,
  args: Record<string, any>,
  ctx: { store: StoreService; conversation: Conversation; channel: Channel; effects?: ToolEffects },
): Promise<Record<string, unknown>> {
  const { store, conversation } = ctx;
  const biz = store.getBusiness();
  const started = Date.now();
  const result = await (async (): Promise<Record<string, unknown>> => {
    switch (name) {
      case 'check_availability': {
        const date = String(args.date ?? '');
        if (!isValidDate(date)) return { error: 'Invalid date. Use YYYY-MM-DD.' };
        const svc = findService(biz.services, args.service);
        const slots = store.availableSlots(date, svc?.durationMin);
        return slots.length
          ? { date, free_times: slots, total_free: slots.length }
          : { date, free_times: [], note: 'Closed or fully booked on this date.' };
      }
      case 'book_appointment': {
        const svc = findService(biz.services, args.service);
        if (!svc) return { error: `Unknown service. Options: ${biz.services.map((s) => s.name).join(', ')}` };
        const date = String(args.date);
        const time = String(args.time);
        if (!store.availableSlots(date, svc.durationMin).includes(time)) {
          return { error: 'That time is not free.', free_times: store.availableSlots(date, svc.durationMin) };
        }
        const customerName = String(args.customer_name ?? '').trim();
        if (!customerName) return { error: 'Ask for the customer name first.' };
        const phone = cleanPhone(args.phone) ?? cleanPhone(conversation.customerPhone);
        if (!phone) return { error: 'Ask for a 10-digit phone number first.' };
        const b = store.createBooking({
          customerName,
          phone,
          service: svc.name,
          date,
          time,
          language: args.language,
          source: ctx.channel,
        });
        return { ok: true, booking_id: b.id, service: b.service, date: b.date, time: b.time };
      }
      case 'find_booking': {
        // Search by number only. With caller ID, only the caller's own; the browser has none, so it asks.
        const browser = ctx.channel === 'browser';
        const phone = cleanPhone(browser ? args.phone : conversation.customerPhone);
        if (browser && !phone) return { error: 'Ask for the phone number used for the booking.' };
        const today = localNow().date;
        const found = store
          .findBookings({ phone })
          .filter((b) => b.date >= today)
          .map((b) => ({ booking_id: b.id, name: b.customerName, service: b.service, date: b.date, time: b.time }));
        return found.length ? { bookings: found } : { bookings: [], note: 'No upcoming bookings found.' };
      }
      case 'reschedule_appointment': {
        const b = store.getBooking(String(args.booking_id));
        // Same answer for "not yours" and "does not exist", so we reveal nothing.
        if (!b || b.status === 'cancelled' || !ownsBooking(b, conversation, args.phone)) return { error: 'Booking not found.' };
        const date = String(args.date);
        const time = String(args.time);
        if (!isValidDate(date)) return { error: 'Invalid date. Use YYYY-MM-DD.' };
        if (!/^\d{2}:\d{2}$/.test(time)) return { error: 'Invalid time. Use HH:mm.' };
        const svc = findService(biz.services, b.service);
        // Free the old slot while checking, so moving within the same day works.
        const old = { date: b.date, time: b.time };
        const status = b.status;
        let ok = false;
        b.status = 'cancelled';
        try {
          ok = store.availableSlots(date, svc?.durationMin).includes(time);
        } finally {
          b.status = status;
        }
        if (!ok) return { error: 'That time is not free.', free_times: store.availableSlots(date, svc?.durationMin) };
        store.updateBooking(b.id, { date, time, status: 'rescheduled' });
        return { ok: true, booking_id: b.id, from: old, to: { date, time } };
      }
      case 'cancel_appointment': {
        const b = store.getBooking(String(args.booking_id));
        if (!b || b.status === 'cancelled' || !ownsBooking(b, conversation, args.phone)) return { error: 'Booking not found.' };
        store.updateBooking(b.id, { status: 'cancelled' });
        return { ok: true, booking_id: b.id };
      }
      case 'take_message': {
        const message = String(args.message ?? '').trim();
        if (!message) return { error: 'Ask what message to leave.' };
        const f = store.addFollowUp({
          name: args.name ?? 'Unknown',
          phone: cleanPhone(args.phone) ?? cleanPhone(conversation.customerPhone),
          message,
          reason: 'message',
          conversationId: conversation.id,
        });
        return { ok: true, reference: f.id, note: 'Staff will call back during working hours.' };
      }
      case 'search_knowledge': {
        const results = searchKnowledge(biz.knowledge ?? [], String(args.query ?? ''));
        return results.length ? { results } : { results: [], note: 'Nothing found. Say you will check with staff and offer take_message.' };
      }
      case 'transfer_to_human': {
        const reason = String(args.reason ?? 'Customer asked for a person');
        const urgency = String(args.urgency ?? 'normal');
        const transferred = (await ctx.effects?.onHandoff?.(reason, urgency)) ?? false;
        conversation.handoff = { reason, urgency, at: nowIso(), transferred };
        store.addFollowUp({
          name: 'Caller',
          phone: conversation.customerPhone,
          message: `Handoff (${urgency}): ${reason}`,
          reason: 'handoff',
          conversationId: conversation.id,
        });
        return transferred
          ? { ok: true, status: 'Connecting to staff now. Say one short line, then stop talking.' }
          : { ok: true, status: 'No staff line is free right now. Tell the customer staff will call back very soon. A follow-up was created.' };
      }
      case 'end_call': {
        setTimeout(() => ctx.effects?.onEndCall?.(), 1500);
        return { ok: true, note: 'Say nothing more.' };
      }
      default:
        return { error: `Unknown tool ${name}` };
    }
  })();
  // Audit line for the server log. Arguments are left out: they hold names and phone numbers.
  const ms = Date.now() - started;
  log.log(`tool=${name} ms=${ms} conversation=${conversation.id} ${result.error ? `error="${result.error}"` : 'ok'}`);
  conversation.toolCalls.push({ name, args, result, at: nowIso(), ms });
  store.saveConversation(conversation);
  return result;
}

/** Exact name, else the single best word overlap. A tie returns nothing, so the agent asks. */
function findService<T extends { name: string }>(services: T[], q?: string): T | undefined {
  if (!q) return undefined;
  const exact = services.find((x) => x.name.toLowerCase() === String(q).toLowerCase());
  if (exact) return exact;
  const words = (v: string) => v.toLowerCase().replace(/\(.*?\)/g, '').replace(/\btooth\b/g, 'teeth').split(/[^a-z]+/).filter(Boolean);
  const want = words(String(q));
  const scored = services.map((s) => {
    const have = words(s.name);
    return { s, score: want.filter((w) => have.includes(w)).length / Math.max(have.length, want.length, 1) };
  });
  const best = Math.max(0, ...scored.map((x) => x.score));
  const top = scored.filter((x) => x.score === best);
  return best > 0 && top.length === 1 ? top[0].s : undefined;
}

/** A customer may only change a booking under their own number. The browser has no caller ID, so they give it. */
function ownsBooking(b: Booking, conversation: Conversation, argsPhone?: string): boolean {
  const owner = cleanPhone(b.phone);
  if (!owner) return false;
  if (owner === cleanPhone(conversation.customerPhone)) return true;
  return conversation.channel === 'browser' && owner === cleanPhone(argsPhone);
}

function cleanPhone(p?: string): string | undefined {
  if (!p) return undefined;
  const d = String(p).replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : undefined;
}
