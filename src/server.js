const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb, UserError } = require('./db');
const { accounts } = require('./accounts');
const { play, rouletteTable } = require('./play');

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
function config(env = process.env) {
  return {
    port: num(env.PORT, 3000), dbPath: env.DB_PATH || 'casino.db',
    minAge: num(env.MIN_AGE, 21), startChips: num(env.START_CHIPS, 300),
    // Published welcome boost: extra pay on a new player's first slot spins, up to a stake cap.
    boostSpins: num(env.BOOST_SPINS, 20), boostPercent: num(env.BOOST_PERCENT, 40), boostMaxStake: num(env.BOOST_MAX_STAKE, 50),
    minBet: 10, maxBet: num(env.MAX_BET, 500), maxRound: num(env.MAX_ROUND, 5000),
    betMs: num(env.BET_MS, 20000), spinMs: num(env.SPIN_MS, 5000), showMs: num(env.SHOW_MS, 5000),
    requireApproval: env.REQUIRE_APPROVAL === 'true',
    secureCookie: env.SECURE_COOKIE === 'true',
    // Country blocking relies on a header set by your CDN or proxy, such as Cloudflare's cf-ipcountry.
    countryHeader: (env.COUNTRY_HEADER || '').toLowerCase(),
    blocked: (env.BLOCKED_COUNTRIES ?? 'IN').split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
    trustProxy: env.TRUST_PROXY === 'true',
  };
}

const STATIC = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
};

function createApp(cfg) {
  const db = openDb(cfg.dbPath);
  const acc = accounts(db, cfg);
  const games = play(db, acc, cfg);
  const clients = new Map(); // response -> user id
  const broadcast = () => {
    const msg = `data: ${JSON.stringify({ ...table.snapshot(), online: new Set(clients.values()).size })}\n\n`;
    for (const res of clients.keys()) {
      if (res.writableLength > 65536) res.destroy(); else res.write(msg);
    }
  };
  const table = rouletteTable(db, acc, cfg, broadcast);
  // Many bets arrive at once, so send at most four updates a second.
  let queued = null;
  const changed = () => { queued ||= setTimeout(() => { queued = null; broadcast(); }, 250); };

  const hits = new Map();
  function limit(key, max, ms) {
    const now = Date.now(), h = hits.get(key);
    if (!h || h.reset < now) { if (hits.size > 50000) hits.clear(); hits.set(key, { n: 1, reset: now + ms }); return; }
    if (++h.n > max) throw new UserError('Too many requests. Slow down.', 429);
  }

  function send(res, status, body, extra = {}) {
    res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });
    res.end(JSON.stringify(body));
  }
  async function readBody(req) {
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 4096) throw new UserError('Request too large', 413); }
    try { const b = JSON.parse(raw || '{}'); if (b && typeof b === 'object') return b; } catch {}
    throw new UserError('Bad request');
  }
  const cookie = (token, age) => `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${cfg.secureCookie ? '; Secure' : ''}`;
  const me = u => ({
    name: u.name, role: u.role, status: u.status, balance: u.balance, lossLimit: u.loss_limit,
    pendingAt: u.pending_at, excludedUntil: u.excluded_until, lossToday: acc.lossToday(u.id),
    hand: games.currentHand(u.id), bets: table.myBets(u.id),
    boost: { spins: games.boostLeft(u.id), percent: cfg.boostPercent, maxStake: cfg.boostMaxStake },
  });

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (cfg.countryHeader) {
      const country = String(req.headers[cfg.countryHeader] || '').toUpperCase();
      if (!country || cfg.blocked.includes(country)) return send(res, 451, { error: 'This service is not available where you are.' });
    }
    if (req.method === 'GET' && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      res.writeHead(200, { ...HEADERS, 'Content-Type': type + '; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(__dirname, '..', 'public', file)));
    }
    const ip = (cfg.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
    const token = /(?:^|;\s*)sid=([0-9a-f]{64})/.exec(req.headers.cookie || '')?.[1];
    const route = `${req.method} ${url.pathname}`;
    let body = {};
    if (req.method === 'POST') {
      // Cross-site protection: JSON only, and the Origin must match this host.
      if (!String(req.headers['content-type']).startsWith('application/json')) throw new UserError('Send JSON', 415);
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw new UserError('Wrong origin', 403);
      body = await readBody(req);
    }
    if (route === 'POST /api/register' || route === 'POST /api/login') {
      limit('auth:' + ip, num(process.env.AUTH_PER_MIN, 20), 60000);
      const id = route.endsWith('register') ? await acc.register(body) : await acc.login(body);
      return send(res, 200, me(acc.getUser(id)), { 'Set-Cookie': cookie(acc.startSession(id), 86400) });
    }
    const user = acc.fromToken(token);
    if (!user) throw new UserError('Please sign in', 401);
    limit('user:' + user.id, 300, 60000);

    if (route === 'GET /api/me') return send(res, 200, me(user));
    if (route === 'GET /api/events') {
      if ([...clients.values()].filter(id => id === user.id).length >= 3) throw new UserError('Too many open tabs', 429);
      res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      clients.set(res, user.id);
      req.on('close', () => { clients.delete(res); changed(); });
      changed();
      return;
    }
    if (route === 'GET /api/history') return send(res, 200, db.q('SELECT ts,kind,delta,balance,detail FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 50').all(user.id));
    if (route === 'POST /api/logout') { acc.endSession(token); return send(res, 200, {}, { 'Set-Cookie': cookie('', 0) }); }
    if (route === 'POST /api/slots') return send(res, 200, games.slots(user.id, body.stake));
    if (route === 'POST /api/blackjack') return send(res, 200, games.blackjack(user.id, body.action, body.stake));
    if (route === 'POST /api/roulette') { const out = table.bet(user.id, body.key, body.amount); changed(); return send(res, 200, { ...out, bets: table.myBets(user.id) }); }
    if (route === 'POST /api/limit') { acc.setLimit(user.id, body.limit); return send(res, 200, me(acc.getUser(user.id))); }
    if (route === 'POST /api/exclude') { acc.exclude(user.id, body.days); return send(res, 200, me(acc.getUser(user.id))); }

    if (url.pathname.startsWith('/api/admin/')) {
      if (user.role !== 'admin') throw new UserError('Admins only', 403);
      if (route === 'GET /api/admin/users') return send(res, 200, db.q('SELECT id,name,status,balance,dob,created FROM users ORDER BY id DESC LIMIT 500').all());
      const target = acc.getUser(body.id);
      if (!target) throw new UserError('No such user', 404);
      if (route === 'POST /api/admin/status') {
        if (!['active', 'suspended'].includes(body.status) || target.role === 'admin') throw new UserError('Not allowed');
        db.q('UPDATE users SET status=? WHERE id=?').run(body.status, target.id);
        console.log(`admin ${user.name} set user ${target.id} ${body.status}`);
        return send(res, 200, {});
      }
      if (route === 'POST /api/admin/chips') {
        if (!Number.isSafeInteger(body.delta) || Math.abs(body.delta) > 1e6) throw new UserError('Enter a whole number up to 1,000,000');
        return send(res, 200, { balance: db.move(target.id, body.delta, 'admin', 'by ' + user.name) });
      }
    }
    throw new UserError('Not found', 404);
  }

  const server = http.createServer((req, res) => handle(req, res).catch(e => {
    if (!(e instanceof UserError)) console.error(e);
    if (!res.headersSent) send(res, e instanceof UserError ? e.status : 500, { error: e instanceof UserError ? e.message : 'Something went wrong' });
    else res.end();
  }));

  let beat;
  async function start() {
    const { ADMIN_USER, ADMIN_PASSWORD } = process.env;
    if (ADMIN_USER && ADMIN_PASSWORD && !db.q('SELECT 1 x FROM users WHERE name=?').get(ADMIN_USER))
      await acc.register({ name: ADMIN_USER, password: ADMIN_PASSWORD, dob: '1970-01-01' }, 'admin');
    table.start();
    beat = setInterval(broadcast, 15000);
    await new Promise(ok => server.listen(cfg.port, ok));
    return server.address().port;
  }
  function stop() {
    table.stop(); clearInterval(beat); clearTimeout(queued);
    server.closeAllConnections(); server.close(); db.close();
  }
  return { start, stop, db, acc };
}
module.exports = { createApp, config };

if (require.main === module) {
  const cfg = config();
  const app = createApp(cfg);
  app.start().then(port => console.log(`Casino running on http://localhost:${port}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { app.stop(); process.exit(0); });
}
