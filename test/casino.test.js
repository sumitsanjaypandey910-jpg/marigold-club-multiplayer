const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../src/games');
const { openDb } = require('../src/db');
const { accounts, age } = require('../src/accounts');
const { play, rouletteTable } = require('../src/play');
const { createApp, config } = require('../src/server');

const cfg = () => config({ DB_PATH: ':memory:', PORT: '0' });
async function setup(rand) {
  const c = cfg(), db = openDb(':memory:'), acc = accounts(db, c);
  const id = await acc.register({ name: 'asha', password: 'long-password', dob: '1990-01-01' });
  return { c, db, acc, id, games: play(db, acc, c, rand), bal: () => acc.getUser(id).balance };
}

test('slot and roulette returns match the advertised figures', () => {
  let s = 0;
  for (const a of G.STRIP) for (const b of G.STRIP) for (const c of G.STRIP) s += G.slotMultiplier([a, b, c]);
  assert.equal((s / G.STRIP.length ** 3).toFixed(3), '0.700');
  for (const key of ['7', 'red', 'even', '2nd 12']) {
    let t = 0; for (let n = 0; n < 37; n++) t += G.roulettePayout(key, n, 1);
    assert.equal(t, 36, key);
  }
  assert.equal(G.isBetKey('constructor'), false);
  assert.equal(G.isBetKey('37'), false);
});

test('blackjack totals and settlement', () => {
  assert.equal(G.total(['A♠', 'A♥', '9♦']), 21);
  assert.equal(G.settle(['A♠', 'K♠'], ['9♠', '9♥'], 100).back, 250);
  assert.equal(G.settle(['10♠', '8♠'], ['9♠', '9♥'], 100).back, 100);
  assert.equal(G.settle(['10♠', '6♠', 'K♦'], ['10♣', '6♣', 'K♣'], 100).back, 0);
});

test('under-age and bad stakes are refused, balance stays put', async () => {
  const { acc, games, id, bal } = await setup();
  await assert.rejects(acc.register({ name: 'kid', password: 'long-password', dob: '2015-01-01' }), /21 or older/);
  assert.equal(age('2000-02-30'), -1);
  for (const bad of [-10, 0, 15, 510, '10', 1e9, null]) assert.throws(() => games.slots(id, bad), undefined, String(bad));
  assert.equal(bal(), 300);
});

test('loss limit and self-exclusion block betting', async () => {
  const { acc, games, id } = await setup(() => 0); // every reel shows 7
  acc.setLimit(id, 50);
  assert.throws(() => games.slots(id, 100), /loss limit/);
  acc.setLimit(id, 500);
  assert.equal(acc.getUser(id).loss_limit, 50, 'raising a limit must wait');
  acc.exclude(id, 1);
  assert.throws(() => games.slots(id, 10), /self-exclusion/);
});

test('welcome boost is limited to early, small spins', async () => {
  const { games, id, bal } = await setup(() => 0); // every reel shows 7
  assert.equal(games.slots(id, 60).boosted, false, 'stake above the cap');
  const before = bal();
  const r = games.slots(id, 10);
  assert.equal(r.win, 10 * 187 * 1.4);
  assert.equal(bal(), before - 10 + r.win);
  assert.equal(r.boostSpins, 18);
  for (let i = 0; i < 18; i++) games.slots(id, 10);
  assert.equal(games.slots(id, 10).win, 1870);
});

test('roulette pays winners and refunds after a restart', async () => {
  const { c, db, acc, id, bal } = await setup();
  const table = rouletteTable(db, acc, c, () => {}, () => 1);
  table.open();
  table.bet(id, 'red', 100);
  table.advance();
  assert.throws(() => table.bet(id, 'red', 100), /closed/);
  table.advance();
  assert.equal(bal(), 400);
  table.advance();
  table.bet(id, '5', 50);
  table.refundOpen();
  assert.equal(bal(), 400);
});

test('a second deal is refused while a hand is open', async () => {
  let i = 0; const picks = [0, 0, 10, 10, 10, 10];
  const { games, id } = await setup(() => picks[i++] ?? 0);
  const h = games.blackjack(id, 'deal', 100);
  if (!h.done) {
    assert.equal(h.dealer[1], null, 'hole card must stay hidden');
    assert.throws(() => games.blackjack(id, 'deal', 100), /current hand/);
    assert.equal(games.blackjack(id, 'stand').done, true);
  }
});

test('the web server refuses cross-site and non-admin requests', async () => {
  const app = createApp(cfg());
  const base = 'http://127.0.0.1:' + await app.start();
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/api/slots', { stake: 10 })).status, 401);
    const r = await post('/api/register', { name: 'ravi', password: 'long-password', dob: '1990-01-01' });
    const Cookie = r.headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/slots', { stake: 10 }, { Cookie })).status, 200);
    assert.equal((await post('/api/slots', { stake: 10 }, { Cookie, Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post('/api/admin/chips', { id: 1, delta: 100 }, { Cookie })).status, 403);
    assert.equal((await fetch(base + '/../src/db.js', { headers: { Cookie } })).status, 404);
  } finally { app.stop(); }
});

test('country blocking', async () => {
  const app = createApp({ ...cfg(), countryHeader: 'cf-ipcountry' });
  const base = 'http://127.0.0.1:' + await app.start();
  try {
    assert.equal((await fetch(base + '/', { headers: { 'cf-ipcountry': 'IN' } })).status, 451);
    assert.equal((await fetch(base + '/')).status, 451);
    assert.equal((await fetch(base + '/', { headers: { 'cf-ipcountry': 'AE' } })).status, 200);
  } finally { app.stop(); }
});
