process.env.TZ = 'Asia/Manila';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, PUNCH } from '../src/db.js';
import {
  buildShifts, buildWeeklyReport, weekStart, addDays, statusFromLast, dayNames,
  hm, decimalHours, reportTable, reportCsv, parseClockTime, weekLabel,
} from '../src/hours.js';

const H = 3600000, M = 60000;
// local(…) = Philippine time. Dec 6, 2026 is a Sunday.
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

test('night shift 10 PM – 7 AM with 1h break: 8h worked, 7h night diff, no OT', () => {
  const [s] = buildShifts([
    { id: 1, type: PUNCH.IN, ts: local(2026, 12, 7, 22) },
    { id: 2, type: PUNCH.BREAK_START, ts: local(2026, 12, 8, 2) },
    { id: 3, type: PUNCH.BREAK_END, ts: local(2026, 12, 8, 3) },
    { id: 4, type: PUNCH.OUT, ts: local(2026, 12, 8, 7) },
  ]);
  assert.equal(s.workedMs, 8 * H);
  assert.equal(s.breakMs, 1 * H);
  assert.equal(s.overtimeMs, 0);
  assert.equal(s.nightMs, 7 * H); // 10PM–6AM is 8h, minus the 1h break
});

test('overtime: night shift until 9 AM gives 2h OT', () => {
  const [s] = buildShifts([
    { id: 1, type: PUNCH.IN, ts: local(2026, 12, 9, 22) },
    { id: 2, type: PUNCH.BREAK_START, ts: local(2026, 12, 10, 2) },
    { id: 3, type: PUNCH.BREAK_END, ts: local(2026, 12, 10, 3) },
    { id: 4, type: PUNCH.OUT, ts: local(2026, 12, 10, 9) },
  ]);
  assert.equal(s.workedMs, 10 * H);
  assert.equal(s.overtimeMs, 2 * H);
  assert.equal(s.nightMs, 7 * H);
});

test('day shift noon – 8 PM has no night hours', () => {
  const [s] = buildShifts([
    { id: 1, type: PUNCH.IN, ts: local(2026, 12, 7, 12) },
    { id: 2, type: PUNCH.OUT, ts: local(2026, 12, 7, 20) },
  ]);
  assert.equal(s.workedMs, 8 * H);
  assert.equal(s.nightMs, 0);
});

test('clocking out while on break closes the break', () => {
  const t0 = local(2026, 12, 7, 22);
  const [s] = buildShifts([
    { id: 1, type: PUNCH.IN, ts: t0 },
    { id: 2, type: PUNCH.BREAK_START, ts: t0 + 4 * H },
    { id: 3, type: PUNCH.OUT, ts: t0 + 5 * H },
  ]);
  assert.equal(s.workedMs, 4 * H);
  assert.equal(s.breakMs, 1 * H);
});

test('open shift counts up to now, excluding ongoing break', () => {
  const t0 = local(2026, 12, 7, 22);
  const [s] = buildShifts(
    [{ id: 1, type: PUNCH.IN, ts: t0 }, { id: 2, type: PUNCH.BREAK_START, ts: t0 + 2 * H }],
    t0 + 3 * H
  );
  assert.equal(s.open, true);
  assert.equal(s.onBreak, true);
  assert.equal(s.workedMs, 2 * H);
});

test('status from last punch', () => {
  assert.equal(statusFromLast(undefined), 'off');
  assert.equal(statusFromLast({ type: PUNCH.IN }), 'working');
  assert.equal(statusFromLast({ type: PUNCH.BREAK_START }), 'break');
  assert.equal(statusFromLast({ type: PUNCH.BREAK_END }), 'working');
  assert.equal(statusFromLast({ type: PUNCH.OUT }), 'off');
});

test('weeks start Sunday 00:00 Manila time', () => {
  assert.deepEqual(dayNames(), ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
  assert.equal(weekStart(new Date(local(2026, 12, 12, 23))).getTime(), local(2026, 12, 6)); // Sat -> Sun Dec 6
  assert.equal(weekStart(new Date(local(2026, 12, 6, 22))).getTime(), local(2026, 12, 6));  // Sun 10PM -> same Sunday
});

test('full PH week: night team Mon–Fri + Sunday-night employee who moves to noon shifts', () => {
  const db = openDb(':memory:');
  const add = (u, n, type, ts) => db.addPunch(u, n, type, ts);

  // Ana: Mon–Fri 10PM–7AM, 1h break at 2AM. Wednesday she stays until 9AM (overtime).
  for (const d of [7, 8, 9, 10, 11]) {
    add('ana', 'Ana', PUNCH.IN, local(2026, 12, d, 22));
    add('ana', 'Ana', PUNCH.BREAK_START, local(2026, 12, d + 1, 2));
    add('ana', 'Ana', PUNCH.BREAK_END, local(2026, 12, d + 1, 3));
    add('ana', 'Ana', PUNCH.OUT, local(2026, 12, d + 1, d === 9 ? 9 : 7));
  }

  // Bea: Sunday 10PM–Mon 7AM (1h break), then Mon–Fri 12NN–8PM.
  add('bea', 'Bea', PUNCH.IN, local(2026, 12, 6, 22));
  add('bea', 'Bea', PUNCH.BREAK_START, local(2026, 12, 7, 2));
  add('bea', 'Bea', PUNCH.BREAK_END, local(2026, 12, 7, 3));
  add('bea', 'Bea', PUNCH.OUT, local(2026, 12, 7, 7));
  for (const d of [7, 8, 9, 10, 11]) {
    add('bea', 'Bea', PUNCH.IN, local(2026, 12, d, 12));
    add('bea', 'Bea', PUNCH.OUT, local(2026, 12, d, 20));
  }
  // Bea's NEXT Sunday-night shift belongs to the following week.
  add('bea', 'Bea', PUNCH.IN, local(2026, 12, 13, 22));
  add('bea', 'Bea', PUNCH.OUT, local(2026, 12, 14, 7));

  const ws = weekStart(new Date(local(2026, 12, 9)));
  const punches = db.punchesBetween(ws.getTime() - 2 * 24 * H, addDays(ws, 7).getTime());
  const r = buildWeeklyReport(punches, ws, local(2026, 12, 14, 12));

  const ana = r.rows.find((x) => x.name === 'Ana');
  const bea = r.rows.find((x) => x.name === 'Bea');

  // Ana: shifts credited to the day they START (Mon..Fri), Fri shift ends Sat 7AM but stays on Fri.
  assert.deepEqual(ana.days.map((ms) => ms / H), [0, 8, 8, 10, 8, 8, 0]);
  assert.equal(ana.totalMs, 42 * H);
  assert.equal(ana.overtimeMs, 2 * H);
  assert.equal(ana.nightMs, 35 * H);
  assert.equal(ana.daysWorked, 5);

  // Bea: Sunday night + Mon–Fri noon shifts all in ONE week; next Sunday excluded.
  assert.deepEqual(bea.days.map((ms) => ms / H), [8, 8, 8, 8, 8, 8, 0]);
  assert.equal(bea.totalMs, 48 * H);
  assert.equal(bea.daysWorked, 6);
  assert.equal(bea.nightMs, 7 * H);
  assert.equal(bea.overtimeMs, 0);

  const table = reportTable(r);
  const csv = reportCsv(r);
  console.log('\n' + weekLabel(r) + '\n' + table + '\n\n' + csv);
  assert.equal(weekLabel(r), 'Dec 6 – Dec 12, 2026');
  assert.match(csv, /Ana,"Dec 9, 2026",Wed,10:00 PM,9:00 AM \(\+1 day\),1,60,10\.00,8\.00,2\.00,7\.00,$/m);
  assert.match(csv, /Ana,,WEEK TOTAL,,,,300,42\.00,40\.00,2\.00,35\.00,$/m);
  assert.equal(ana.noBreakShifts.length, 0);
  assert.equal(bea.noBreakShifts.length, 0); // 8h noon shifts without a break are fine
});

test('formatting and clock time parsing', () => {
  assert.equal(hm(7.5 * H), '7:30');
  assert.equal(decimalHours(7.25 * H), '7.25');
  const base = new Date(local(2026, 12, 8, 20));
  assert.equal(parseClockTime('17:30', base), local(2026, 12, 8, 17, 30));
  assert.equal(parseClockTime('7am', base), local(2026, 12, 8, 7));
  assert.equal(parseClockTime('12nn'.replace('nn', 'pm'), base), local(2026, 12, 8, 12));
  assert.equal(parseClockTime('12am', base), local(2026, 12, 8, 0));
  assert.equal(parseClockTime('25:00', base), null);
  assert.equal(parseClockTime('banana', base), null);
});

test('no-break warning: long shift with no /break is flagged, normal ones are not', () => {
  const db = openDb(':memory:');
  // Forgot /break: 10PM–7AM straight = 9h, looks like 1h OT -> flagged
  db.addPunch('c', 'Cris', PUNCH.IN, local(2026, 12, 7, 22));
  db.addPunch('c', 'Cris', PUNCH.OUT, local(2026, 12, 8, 7));
  // Took the break properly -> not flagged
  db.addPunch('c', 'Cris', PUNCH.IN, local(2026, 12, 8, 22));
  db.addPunch('c', 'Cris', PUNCH.BREAK_START, local(2026, 12, 9, 1));
  db.addPunch('c', 'Cris', PUNCH.BREAK_END, local(2026, 12, 9, 2));
  db.addPunch('c', 'Cris', PUNCH.OUT, local(2026, 12, 9, 7));
  // Still clocked in with no break yet -> not flagged (shift not finished)
  db.addPunch('c', 'Cris', PUNCH.IN, local(2026, 12, 9, 22));

  const ws = weekStart(new Date(local(2026, 12, 9)));
  const r = buildWeeklyReport(db.punchesBetween(ws.getTime() - 2 * 24 * H, addDays(ws, 7).getTime()), ws, local(2026, 12, 10, 8));
  const cris = r.rows[0];
  assert.deepEqual(cris.shifts.map((s) => s.noBreak), [true, false, false]);
  assert.equal(cris.noBreakShifts.length, 1);
  assert.match(reportTable(r), /Cris.* \* ⚠$/m);
  const csv = reportCsv(r);
  console.log('\n' + reportTable(r) + '\n\n' + csv);
  assert.match(csv, /Mon,10:00 PM,7:00 AM \(\+1 day\),0,0,9\.00,8\.00,1\.00,8\.00,NO BREAK LOGGED - check overtime/);
  assert.match(csv, /WEEK TOTAL.*,1 shift\(s\) with no break$/m);
});
