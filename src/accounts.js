const crypto = require('node:crypto');
const { UserError } = require('./db');

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (pw, salt) => new Promise((ok, no) =>
  crypto.scrypt(pw, salt, 64, (e, k) => (e ? no(e) : ok(k))));
const DAY = 86400000;
// Day boundary for loss limits is midnight in Dubai (UTC+4, no daylight saving).
const dayStart = (now = Date.now()) => Math.floor((now + 4 * 3600000) / DAY) * DAY - 4 * 3600000;

function age(dob, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return -1;
  const d = new Date(dob + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dob) return -1;
  let a = now.getUTCFullYear() - d.getUTCFullYear();
  if (now < new Date(Date.UTC(now.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))) a--;
  return a;
}

function accounts(db, cfg) {
  const { q, tx, move } = db;

  async function register({ name, password, dob }, role = 'player') {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_]{3,20}$/.test(name)) throw new UserError('Name: 3 to 20 letters, numbers or _');
    if (typeof password !== 'string' || password.length < 10 || password.length > 200) throw new UserError('Password needs at least 10 characters');
    if (age(String(dob)) < cfg.minAge || age(String(dob)) > 120) throw new UserError(`You must be ${cfg.minAge} or older`, 403);
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = (await scrypt(password, salt)).toString('hex');
    return tx(() => {
      if (q('SELECT 1 x FROM users WHERE name=?').get(name)) throw new UserError('That name is taken', 409);
      const status = role === 'player' && cfg.requireApproval ? 'pending' : 'active';
      const id = Number(q('INSERT INTO users(name,salt,hash,dob,role,status,created) VALUES(?,?,?,?,?,?,?)')
        .run(name, salt, hash, dob, role, status, Date.now()).lastInsertRowid);
      move(id, cfg.startChips, 'welcome');
      return id;
    });
  }

  const fails = new Map();
  async function login({ name, password }) {
    const key = String(name).toLowerCase();
    const f = fails.get(key);
    if (f && f.n >= 5 && Date.now() < f.until) throw new UserError('Too many tries. Wait 15 minutes.', 429);
    const u = q('SELECT * FROM users WHERE name=?').get(String(name));
    const hash = await scrypt(String(password).slice(0, 200), u ? u.salt : 'none');
    if (!u || !crypto.timingSafeEqual(hash, Buffer.from(u.hash, 'hex'))) {
      if (fails.size > 10000) fails.clear();
      fails.set(key, { n: (f && Date.now() < f.until ? f.n : 0) + 1, until: Date.now() + 900000 });
      throw new UserError('Wrong name or password', 401);
    }
    fails.delete(key);
    return u.id;
  }

  function startSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    q('DELETE FROM sessions WHERE expires<?').run(Date.now());
    q('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(sha(token), userId, Date.now() + DAY);
    return token;
  }
  const endSession = token => q('DELETE FROM sessions WHERE token=?').run(sha(token));

  function getUser(id) {
    const u = q('SELECT * FROM users WHERE id=?').get(id);
    if (u && u.pending_at && u.pending_at <= Date.now()) {
      q('UPDATE users SET loss_limit=pending_limit, pending_limit=NULL, pending_at=NULL WHERE id=?').run(id);
      return getUser(id);
    }
    return u;
  }
  function fromToken(token) {
    const s = token && q('SELECT user_id FROM sessions WHERE token=? AND expires>?').get(sha(token), Date.now());
    return s ? getUser(s.user_id) : null;
  }

  // Net loss today from play only (welcome chips and admin adjustments are ignored).
  const lossToday = id => Math.max(0, -q(
    "SELECT COALESCE(SUM(delta),0) s FROM ledger WHERE user_id=? AND ts>=? AND kind IN ('slots','roulette','blackjack')")
    .get(id, dayStart()).s);

  // Call before taking any stake.
  function assertCanBet(id, stake) {
    const u = getUser(id);
    if (!Number.isSafeInteger(stake) || stake < cfg.minBet || stake > cfg.maxBet)
      throw new UserError(`Stake must be between ${cfg.minBet} and ${cfg.maxBet}`);
    if (u.status !== 'active') throw new UserError(u.status === 'pending' ? 'Your account is waiting for approval' : 'Your account is suspended', 403);
    if (u.excluded_until > Date.now()) throw new UserError('You are on a self-exclusion break', 403);
    if (u.loss_limit !== null && lossToday(id) + stake > u.loss_limit) throw new UserError('This bet would pass your daily loss limit', 403);
  }

  // Lowering a limit applies now; raising or removing it waits 24 hours.
  function setLimit(id, limit) {
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0 || limit > 1e9)) throw new UserError('Enter a whole number of chips');
    const u = getUser(id);
    if (limit !== null && (u.loss_limit === null || limit <= u.loss_limit))
      q('UPDATE users SET loss_limit=?, pending_limit=NULL, pending_at=NULL WHERE id=?').run(limit, id);
    else if (u.loss_limit !== null)
      q('UPDATE users SET pending_limit=?, pending_at=? WHERE id=?').run(limit, Date.now() + DAY, id);
  }
  function exclude(id, days) {
    if (![1, 7, 30, 180].includes(days)) throw new UserError('Choose 1, 7, 30 or 180 days');
    const until = Math.max(getUser(id).excluded_until || 0, Date.now() + days * DAY);
    q('UPDATE users SET excluded_until=? WHERE id=?').run(until, id);
  }

  return { register, login, startSession, endSession, fromToken, getUser, assertCanBet, lossToday, setLimit, exclude };
}
module.exports = { accounts, age, dayStart };
