import { config } from '../config';
import { BusinessProfile } from './types';

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function nowIso() {
  return new Date().toISOString();
}

/** Today's date (YYYY-MM-DD) and time (HH:mm) in the business time zone. */
export function localNow(tz = config.timezone): { date: string; time: string; weekday: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    weekday: 'long',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}`, weekday: get('weekday') };
}

export function toMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function fromMin(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export function weekdayKey(date: string): string {
  // Parse as UTC noon so the weekday never shifts by time zone.
  return DAY_KEYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
}

export function isValidDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const d = new Date(`${date}T12:00:00Z`);
  // Round trip rejects days like 2027-02-30, which Date silently rolls into March.
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

/**
 * Free start times on a date, given opening hours and taken bookings.
 * Past times today are excluded.
 */
export function freeSlots(
  biz: BusinessProfile,
  date: string,
  taken: { time: string; durationMin: number }[],
  durationMin = biz.slotMinutes,
  now = localNow(),
): string[] {
  if (!isValidDate(date) || date < now.date) return [];
  const ranges = biz.hours[weekdayKey(date)] ?? [];
  const busy = taken.map((t) => [toMin(t.time), toMin(t.time) + t.durationMin]);
  const out: string[] = [];
  for (let i = 0; i + 1 < ranges.length; i += 2) {
    const open = toMin(ranges[i]);
    const close = toMin(ranges[i + 1]);
    for (let s = open; s + durationMin <= close; s += biz.slotMinutes) {
      if (date === now.date && s <= toMin(now.time)) continue;
      const e = s + durationMin;
      if (busy.some(([bs, be]) => s < be && e > bs)) continue;
      out.push(fromMin(s));
    }
  }
  return out;
}
