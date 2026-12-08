// One date format for the whole CRM: DD/MM/YYYY (and DD/MM/YYYY, HH:mm).
// Values stay ISO (YYYY-MM-DD) in state, APIs and the database; only what
// people see and type uses this format. See src/components/ui/date-input.tsx.

const pad = (n: number) => String(n).padStart(2, '0');

/** '2026-12-08' (or '2026-12-08T10:00', '2026-12-08 10:00:00') -> '08/12/2026'; '' when not a date. */
export function isoToDisplayDate(iso: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

/** '08/12/2026' -> '2026-12-08'; null unless it is a real calendar date. */
export function displayToIsoDate(display: string | null | undefined): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(display || '').trim());
  if (!match) return null;
  const [, dd, mm, yyyy] = match;
  const day = Number(dd);
  const month = Number(mm);
  const year = Number(yyyy);
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return null;
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return `${yyyy}-${mm}-${dd}`;
}

function toDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value);
  // A bare date has no time zone: read it as a calendar day, never shifted.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  const parsed = new Date(text.includes(' ') && !text.includes('T') ? text.replace(' ', 'T') : text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Any date-ish value -> '08/12/2026'; `fallback` when empty or invalid. */
export function formatDate(value: unknown, fallback = '-'): string {
  const date = toDate(value);
  return date ? `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}` : fallback;
}

/** Any date-ish value -> '08/12/2026, 14:05'; `fallback` when empty or invalid. */
export function formatDateTime(value: unknown, fallback = '-'): string {
  const date = toDate(value);
  return date ? `${formatDate(date)}, ${pad(date.getHours())}:${pad(date.getMinutes())}` : fallback;
}
