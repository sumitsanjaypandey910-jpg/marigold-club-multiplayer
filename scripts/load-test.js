// Usage: node scripts/load-test.js [players]. Starts a throwaway server and has everyone bet at once.
process.env.AUTH_PER_MIN = '100000';
const { createApp, config } = require('../src/server');
(async () => {
  const players = Number(process.argv[2]) || 500;
  const app = createApp(config({ DB_PATH: ':memory:', PORT: '0', BET_MS: '600000' }));
  const base = 'http://127.0.0.1:' + await app.start();
  const post = (p, body, Cookie) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(Cookie && { Cookie }) }, body: JSON.stringify(body) });
  const cookies = [];
  for (let i = 0; i < players; i += 25) cookies.push(...await Promise.all(Array.from({ length: Math.min(25, players - i) }, async (_, j) =>
    (await post('/api/register', { name: 'player' + (i + j), password: 'long-password', dob: '1990-01-01' })).headers.get('set-cookie').split(';')[0])));
  const abort = new AbortController();
  const streams = await Promise.all(cookies.map(Cookie => fetch(base + '/api/events', { headers: { Cookie }, signal: abort.signal })));
  let t = Date.now(), ok = 0;
  const times = await Promise.all(cookies.map(async c => { const s = Date.now(); const r = await post('/api/roulette', { key: 'red', amount: 10 }, c); if (r.ok) ok++; return Date.now() - s; }));
  times.sort((a, b) => a - b);
  console.log(`${streams.filter(s => s.ok).length} players connected, ${ok}/${players} bets accepted in ${Date.now() - t} ms; 95% answered within ${times[Math.floor(times.length * .95)]} ms`);
  abort.abort(); app.stop();
})();
