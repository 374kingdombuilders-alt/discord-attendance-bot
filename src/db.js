import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const PUNCH = {
  IN: 'IN',
  OUT: 'OUT',
  BREAK_START: 'BREAK_START',
  BREAK_END: 'BREAK_END',
};

export function openDb(file = 'data/attendance.db') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS punches (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id   TEXT    NOT NULL,
      user_name TEXT    NOT NULL,
      type      TEXT    NOT NULL,
      ts        INTEGER NOT NULL,
      note      TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_punches_user_ts ON punches(user_id, ts);
    CREATE INDEX IF NOT EXISTS idx_punches_ts ON punches(ts);
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  const insert = db.prepare(
    'INSERT INTO punches (user_id, user_name, type, ts, note) VALUES (?, ?, ?, ?, ?)'
  );
  const lastPunch = db.prepare(
    'SELECT * FROM punches WHERE user_id = ? ORDER BY ts DESC, id DESC LIMIT 1'
  );
  const lastOfType = db.prepare(
    'SELECT * FROM punches WHERE user_id = ? AND type = ? ORDER BY ts DESC, id DESC LIMIT 1'
  );
  const range = db.prepare(
    'SELECT * FROM punches WHERE ts >= ? AND ts < ? ORDER BY user_id, ts, id'
  );
  const userRange = db.prepare(
    'SELECT * FROM punches WHERE user_id = ? AND ts >= ? AND ts < ? ORDER BY ts, id'
  );
  const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const setSetting = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );

  return {
    raw: db,
    addPunch(userId, userName, type, ts = Date.now(), note = null) {
      insert.run(userId, userName, type, ts, note);
    },
    lastPunch: (userId) => lastPunch.get(userId),
    lastOfType: (userId, type) => lastOfType.get(userId, type),
    punchesBetween: (from, to) => range.all(from, to),
    userPunchesBetween: (userId, from, to) => userRange.all(userId, from, to),
    getSetting: (key) => getSetting.get(key)?.value ?? null,
    setSetting: (key, value) => setSetting.run(key, String(value)),
  };
}
