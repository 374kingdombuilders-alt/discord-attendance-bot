// Pure time-tracking logic (no Discord code) so it can be tested on its own.
// All "local" dates use the process time zone, which is set from the TZ env var
// (Asia/Manila for this company).
import { PUNCH } from './db.js';

const ALL_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const H = 3600000;

/**
 * Report options. Defaults fit a PH night-shift team:
 *  - weekStartDay 0 = Sunday, so a Sunday 10 PM shift and the Mon–Fri shifts after it
 *    land in the same week.
 *  - overtime = worked hours beyond 8 in a single shift.
 *  - night hours = time worked between 10 PM and 6 AM (PH night shift differential).
 */
export const DEFAULTS = { weekStartDay: 0, overtimeAfterHours: 8, nightStartHour: 22, nightEndHour: 6 };

/** Day column names starting from the week's first day. */
export function dayNames(weekStartDay = DEFAULTS.weekStartDay) {
  return ALL_DAYS.map((_, i) => ALL_DAYS[(i + weekStartDay) % 7]);
}

/** Current status from a user's most recent punch. */
export function statusFromLast(last) {
  if (!last || last.type === PUNCH.OUT) return 'off';
  if (last.type === PUNCH.BREAK_START) return 'break';
  return 'working'; // IN or BREAK_END
}

/**
 * Turn one user's punches (sorted by time) into shifts.
 * A shift runs from IN to OUT; break time inside it is subtracted.
 * A shift with no OUT yet is "open" and counted up to `now`.
 */
export function buildShifts(punches, now = Date.now(), opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const shifts = [];
  let cur = null;

  for (const p of punches) {
    switch (p.type) {
      case PUNCH.IN:
        if (cur) continue; // already clocked in; ignore duplicate
        cur = { start: p.ts, end: null, breakList: [], breakStart: null };
        break;
      case PUNCH.BREAK_START:
        if (cur && cur.breakStart === null) cur.breakStart = p.ts;
        break;
      case PUNCH.BREAK_END:
        if (cur && cur.breakStart !== null) {
          cur.breakList.push([cur.breakStart, p.ts]);
          cur.breakStart = null;
        }
        break;
      case PUNCH.OUT:
        if (!cur) continue;
        cur.end = p.ts;
        shifts.push(finish(cur, now, o));
        cur = null;
        break;
    }
  }
  if (cur) shifts.push(finish(cur, now, o));
  return shifts;
}

function finish(s, now, o) {
  const end = s.end ?? now;
  const breaks = [...s.breakList];
  if (s.breakStart !== null) breaks.push([s.breakStart, end]); // break still running (or clocked out on break)
  const breakMs = breaks.reduce((t, [a, b]) => t + (b - a), 0);
  const workedMs = Math.max(0, end - s.start - breakMs);
  const work = subtractIntervals([s.start, end], breaks);
  const overtimeMs = Math.max(0, workedMs - o.overtimeAfterHours * H);
  return {
    start: s.start,
    end: s.end, // null = still clocked in
    open: s.end === null,
    onBreak: s.end === null && s.breakStart !== null,
    breaks: breaks.length,
    breakMs,
    workedMs,
    overtimeMs,
    nightMs: work.reduce((t, iv) => t + nightOverlap(iv, o), 0),
    // Finished shift past the overtime line with no break logged: the employee
    // probably forgot /break, so the "overtime" may really be their unpaid hour.
    noBreak: s.end !== null && breaks.length === 0 && overtimeMs > 0,
  };
}

/** [a,b] minus a list of sorted, non-overlapping intervals inside it. */
function subtractIntervals([a, b], holes) {
  const out = [];
  let cur = a;
  for (const [h1, h2] of holes) {
    if (h1 > cur) out.push([cur, Math.min(h1, b)]);
    cur = Math.max(cur, h2);
  }
  if (cur < b) out.push([cur, b]);
  return out;
}

/** How much of [a,b] falls inside the nightly window (e.g. 22:00–06:00). */
function nightOverlap([a, b], o) {
  let total = 0;
  const d = new Date(a);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - 1);
  while (d.getTime() < b) {
    const ws = new Date(d);
    ws.setHours(o.nightStartHour, 0, 0, 0);
    const we = new Date(d);
    if (o.nightEndHour <= o.nightStartHour) we.setDate(we.getDate() + 1);
    we.setHours(o.nightEndHour, 0, 0, 0);
    total += Math.max(0, Math.min(b, we.getTime()) - Math.max(a, ws.getTime()));
    d.setDate(d.getDate() + 1);
  }
  return total;
}

/** First day (00:00 local) of the week containing `date`. */
export function weekStart(date = new Date(), weekStartDay = DEFAULTS.weekStartDay) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - weekStartDay + 7) % 7));
  return d;
}

export function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}

/** Column index (0..6) of a timestamp within a week starting on weekStartDay. */
export function dayIndex(ts, weekStartDay = DEFAULTS.weekStartDay) {
  return (new Date(ts).getDay() - weekStartDay + 7) % 7;
}

/**
 * Build a weekly report.
 * `punches` should cover [weekStart - 2 days, weekEnd) so shifts that began
 * just before the week are paired correctly. A shift belongs to the day it
 * STARTED: a Monday 10 PM – Tuesday 7 AM shift is Monday's.
 */
export function buildWeeklyReport(punches, wkStart, now = Date.now(), opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const from = wkStart.getTime();
  const to = addDays(wkStart, 7).getTime();

  const byUser = new Map();
  for (const p of punches) {
    if (!byUser.has(p.user_id)) byUser.set(p.user_id, []);
    byUser.get(p.user_id).push(p);
  }

  const rows = [];
  for (const [userId, list] of byUser) {
    list.sort((a, b) => a.ts - b.ts || a.id - b.id);
    const name = list[list.length - 1].user_name;
    const shifts = buildShifts(list, now, o).filter((s) => s.start >= from && s.start < to);
    if (!shifts.length) continue;

    const days = Array(7).fill(0);
    const sum = (k) => shifts.reduce((t, s) => t + s[k], 0);
    for (const s of shifts) days[dayIndex(s.start, o.weekStartDay)] += s.workedMs;
    rows.push({
      userId,
      name,
      days,
      totalMs: sum('workedMs'),
      breakMs: sum('breakMs'),
      overtimeMs: sum('overtimeMs'),
      nightMs: sum('nightMs'),
      daysWorked: days.filter((ms) => ms > 0).length,
      hasOpenShift: shifts.some((s) => s.open),
      noBreakShifts: shifts.filter((s) => s.noBreak),
      shifts,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return {
    from,
    to,
    weekStartDay: o.weekStartDay,
    overtimeAfterHours: o.overtimeAfterHours,
    rows,
    grandTotalMs: rows.reduce((t, r) => t + r.totalMs, 0),
  };
}

/** 27000000 -> "7:30" */
export function hm(ms) {
  const mins = Math.round(ms / 60000);
  return `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
}

/** 27000000 -> "7.50" (decimal hours, handy for payroll) */
export function decimalHours(ms) {
  return (ms / 3600000).toFixed(2);
}

export const fmtDate = (ts) =>
  new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const fmtTime = (ts) =>
  new Date(ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/**
 * Parse "17:30", "5:30pm", "5pm", "5:30 PM" into a timestamp on the same local
 * day as `base`. Returns null if it can't be parsed.
 */
export function parseClockTime(text, base = new Date()) {
  const m = String(text).trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  const ampm = m[3];
  if (min > 59) return null;
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === 'pm' && h !== 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
  } else if (h > 23) return null;
  const d = new Date(base);
  d.setHours(h, min, 0, 0);
  return d.getTime();
}

export function weekLabel(report) {
  const end = report.to - 1;
  return `${fmtDate(report.from).replace(/, \d{4}$/, '')} – ${fmtDate(end)}`;
}

/** Monospace table for a Discord code block. */
export function reportTable(report) {
  const nameW = Math.min(12, Math.max(8, ...report.rows.map((r) => r.name.length)));
  const cell = (s, w = 6) => String(s).padStart(w);
  const header =
    'Employee'.padEnd(nameW) + dayNames(report.weekStartDay).map((d) => cell(d)).join('') + cell('Total', 7) + cell('OT', 6);
  const lines = [header, '-'.repeat(header.length)];
  for (const r of report.rows) {
    const name = (r.name.length > nameW ? r.name.slice(0, nameW - 1) + '…' : r.name).padEnd(nameW);
    const days = r.days.map((ms) => cell(ms ? hm(ms) : '-')).join('');
    lines.push(
      name + days + cell(hm(r.totalMs), 7) + cell(r.overtimeMs ? hm(r.overtimeMs) : '-', 6) + (r.hasOpenShift ? ' *' : '') + (r.noBreakShifts.length ? ' ⚠' : '')
    );
  }
  return lines.join('\n');
}

/** Shift-by-shift CSV for payroll / spreadsheets. */
export function reportCsv(report) {
  const names = dayNames(report.weekStartDay);
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const row = (cells) => cells.map(esc).join(',');
  const lines = [
    row(['Employee', 'Shift Date', 'Day', 'Time In', 'Time Out', 'Breaks', 'Break Minutes',
      'Hours Worked', 'Regular Hours', 'Overtime Hours', 'Night Diff Hours (10PM-6AM)', 'Check']),
  ];
  for (const r of report.rows) {
    for (const s of r.shifts) {
      lines.push(row([
        r.name,
        fmtDate(s.start),
        names[dayIndex(s.start, report.weekStartDay)],
        fmtTime(s.start),
        s.end ? `${fmtTime(s.end)}${new Date(s.end).toDateString() !== new Date(s.start).toDateString() ? ' (+1 day)' : ''}` : 'STILL CLOCKED IN',
        s.breaks,
        Math.round(s.breakMs / 60000),
        decimalHours(s.workedMs),
        decimalHours(s.workedMs - s.overtimeMs),
        decimalHours(s.overtimeMs),
        decimalHours(s.nightMs),
        s.noBreak ? 'NO BREAK LOGGED - check overtime' : '',
      ]));
    }
    lines.push(row([
      r.name, '', 'WEEK TOTAL', '', '', '', Math.round(r.breakMs / 60000),
      decimalHours(r.totalMs), decimalHours(r.totalMs - r.overtimeMs), decimalHours(r.overtimeMs), decimalHours(r.nightMs),
      r.noBreakShifts.length ? `${r.noBreakShifts.length} shift(s) with no break` : '',
    ]));
  }
  return lines.join('\n') + '\n';
}
