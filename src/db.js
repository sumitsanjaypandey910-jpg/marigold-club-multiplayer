// Storage. All money changes go through move(), which writes the balance and a ledger row together.
const { DatabaseSync } = require('node:sqlite');

class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS users(
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL,
      dob TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'player', status TEXT NOT NULL DEFAULT 'active',
      balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0),
      loss_limit INTEGER, pending_limit INTEGER, pending_at INTEGER, excluded_until INTEGER, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ledger(
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL,
      delta INTEGER NOT NULL, balance INTEGER NOT NULL, detail TEXT);
    CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, ts);
    CREATE TABLE IF NOT EXISTS roulette_bets(round INTEGER NOT NULL, user_id INTEGER NOT NULL, key TEXT NOT NULL,
      amount INTEGER NOT NULL, PRIMARY KEY(round, user_id, key));
    CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, result INTEGER);
    CREATE TABLE IF NOT EXISTS hands(user_id INTEGER PRIMARY KEY, state TEXT NOT NULL);
  `);
  const cache = new Map();
  const q = sql => cache.get(sql) || cache.set(sql, db.prepare(sql)).get(sql);
  let depth = 0;
  function tx(fn) {
    if (depth) return fn();
    db.exec('BEGIN IMMEDIATE'); depth++;
    try { const out = fn(); db.exec('COMMIT'); return out; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
    finally { depth--; }
  }
  function move(userId, delta, kind, detail = '') {
    if (!Number.isSafeInteger(delta)) throw new UserError('Invalid amount');
    return tx(() => {
      const u = q('SELECT balance FROM users WHERE id=?').get(userId);
      if (!u) throw new UserError('No such user', 404);
      const balance = u.balance + delta;
      if (balance < 0) throw new UserError('Not enough chips');
      q('UPDATE users SET balance=? WHERE id=?').run(balance, userId);
      q('INSERT INTO ledger(user_id,ts,kind,delta,balance,detail) VALUES(?,?,?,?,?,?)')
        .run(userId, Date.now(), kind, delta, balance, detail);
      return balance;
    });
  }
  return { q, tx, move, close: () => db.close() };
}
module.exports = { openDb, UserError };
