import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'fs';
import { dirname } from 'path';
import { config } from '../config';
import { metrics } from '../metrics';
import { defaultBusiness } from './default-business';
import { Booking, BusinessProfile, Channel, Conversation, Db, FollowUp } from './types';
import { freeSlots, nowIso } from './time';

const SAVE_DELAY_MS = 200;
const SAVE_RETRY_MS = 5_000;

/**
 * Tiny JSON-file store. Good enough for a prototype and a demo;
 * the interface is small so it can be swapped for PostgreSQL later.
 */
@Injectable()
export class StoreService {
  private readonly log = new Logger(StoreService.name);
  private db: Db;
  private saveTimer?: NodeJS.Timeout;
  /** Set when the last write failed, cleared by the next one that works. */
  private saveError?: string;

  constructor() {
    this.db = this.load();
  }

  private load(): Db {
    const file = config.dataFile;
    if (existsSync(file)) {
      try {
        const db = JSON.parse(readFileSync(file, 'utf8')) as Db;
        if (fillMissingBusinessFields(db.business)) {
          this.log.log('Added fields missing from the saved business profile.');
          this.persist();
        }
        return db;
      } catch (e) {
        this.log.error(`Could not read ${file}, starting fresh: ${e}`);
      }
    }
    return { business: structuredClone(defaultBusiness), bookings: [], conversations: [], followUps: [] };
  }

  /** Debounced atomic write. A failed write (disk full, bad path) is logged and tried again, never thrown. */
  private persist(delayMs = SAVE_DELAY_MS) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        this.flush();
      } catch (e) {
        this.log.error(`Could not save ${config.dataFile}, trying again in ${SAVE_RETRY_MS / 1000}s: ${e}`);
        this.persist(SAVE_RETRY_MS);
      }
    }, delayMs);
  }

  flush() {
    const file = config.dataFile;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.db, null, 2));
      renameSync(tmp, file);
      this.saveError = undefined;
    } catch (e) {
      this.saveError = String(e);
      metrics.count('save_failed');
      throw e;
    }
  }

  /** True if the data directory can be written and the last save worked. Used by /api/health. */
  writable(): boolean {
    if (this.saveError) return false;
    try {
      const dir = dirname(config.dataFile);
      mkdirSync(dir, { recursive: true });
      accessSync(dir, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  // ---------- business ----------
  getBusiness(): BusinessProfile {
    return this.db.business;
  }

  setBusiness(b: BusinessProfile) {
    this.db.business = b;
    this.persist();
  }

  // ---------- bookings ----------
  listBookings(): Booking[] {
    return [...this.db.bookings].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  }

  getBooking(id: string) {
    return this.db.bookings.find((b) => b.id === id);
  }

  findBookings(query: { phone?: string; name?: string }): Booking[] {
    const phone = query.phone?.replace(/\D/g, '').slice(-10);
    const name = query.name?.toLowerCase().trim();
    return this.db.bookings.filter(
      (b) =>
        b.status !== 'cancelled' &&
        ((phone && b.phone?.replace(/\D/g, '').endsWith(phone)) ||
          (name && b.customerName.toLowerCase().includes(name))),
    );
  }

  availableSlots(date: string, durationMin?: number): string[] {
    const taken = this.db.bookings
      .filter((b) => b.date === date && b.status !== 'cancelled')
      .map((b) => {
        const svc = this.db.business.services.find((s) => s.name === b.service);
        return { time: b.time, durationMin: svc?.durationMin ?? this.db.business.slotMinutes };
      });
    return freeSlots(this.db.business, date, taken, durationMin);
  }

  createBooking(input: Omit<Booking, 'id' | 'status' | 'createdAt' | 'updatedAt'>): Booking {
    const b: Booking = { ...input, id: shortId(), status: 'booked', createdAt: nowIso(), updatedAt: nowIso() };
    this.db.bookings.push(b);
    this.persist();
    return b;
  }

  updateBooking(id: string, patch: Partial<Booking>): Booking | undefined {
    const b = this.getBooking(id);
    if (!b) return undefined;
    Object.assign(b, patch, { updatedAt: nowIso() });
    this.persist();
    return b;
  }

  // ---------- conversations ----------
  createConversation(channel: Channel, direction: 'inbound' | 'outbound', customerPhone?: string): Conversation {
    const c: Conversation = {
      id: randomUUID(),
      channel,
      direction,
      customerPhone,
      startedAt: nowIso(),
      transcript: [],
      toolCalls: [],
      latencyMs: [],
      usage: { audioInTokens: 0, audioOutTokens: 0, textInTokens: 0, textOutTokens: 0, summaryInTokens: 0, summaryOutTokens: 0 },
    };
    this.db.conversations.push(c);
    this.persist();
    return c;
  }

  saveConversation(_c: Conversation) {
    // Conversations are mutated in place; just schedule a write.
    this.persist();
  }

  getConversation(id: string) {
    return this.db.conversations.find((c) => c.id === id);
  }

  listConversations(): Conversation[] {
    return [...this.db.conversations].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  // ---------- follow-ups ----------
  addFollowUp(f: Omit<FollowUp, 'id' | 'done' | 'createdAt'>): FollowUp {
    const item: FollowUp = { ...f, id: shortId(), done: false, createdAt: nowIso() };
    this.db.followUps.push(item);
    this.persist();
    return item;
  }

  listFollowUps(): FollowUp[] {
    return [...this.db.followUps].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  setFollowUpDone(id: string, done: boolean) {
    const f = this.db.followUps.find((x) => x.id === id);
    if (f) {
      f.done = done;
      this.persist();
    }
    return f;
  }
}

/**
 * Old db files lack fields added later (for example "knowledge"). Fill only what is
 * missing from the demo profile and never overwrite a value the owner already has.
 * Returns true if anything was added.
 */
function fillMissingBusinessFields(business: BusinessProfile): boolean {
  const target = business as unknown as Record<string, unknown>;
  let changed = false;
  for (const key of Object.keys(defaultBusiness) as (keyof BusinessProfile)[]) {
    const missing = key === 'knowledge' ? !Array.isArray(business.knowledge) : target[key] == null;
    if (missing) {
      target[key] = structuredClone(defaultBusiness[key]);
      changed = true;
    }
  }
  return changed;
}

function shortId() {
  return 'VD' + randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
}
