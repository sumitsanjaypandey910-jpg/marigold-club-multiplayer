const $ = s => document.querySelector(s);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const fmt = n => n.toLocaleString('en-US');
const note = t => { $('#note').textContent = t; };
let me = null, chip = 10, events = null, table = null, skew = 0;

async function api(path, body) {
  const res = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: 'Server unreachable' }));
  if (!res.ok) { if (res.status === 401 && me) signedOut(); throw new Error(data.error); }
  return data;
}
// Run an action, showing any error to the player.
const run = fn => async (...a) => { try { await fn(...a); } catch (e) { note(e.message); } };
const setBalance = b => { me.balance = b; $('#bal').textContent = fmt(b); };

/* sign in */
$('#auth').onsubmit = run(async e => {
  e.preventDefault();
  const form = Object.fromEntries(new FormData(e.target));
  signedIn(await api(e.submitter.value, form));
  e.target.reset(); note('');
});
function signedIn(user) {
  me = user;
  $('#auth').hidden = true; $('#app').hidden = false; $('#wallet').hidden = false;
  $('#who').textContent = user.name; setBalance(user.balance);
  tabs(); account(); showBoost(); paintBets(user.bets); if (user.hand) paintHand(user.hand); else buttons();
  events = new EventSource('/api/events');
  events.onmessage = run(async m => {
    const was = table && table.phase;
    table = JSON.parse(m.data); skew = table.now - Date.now(); paintTable();
    if (table.phase !== was && table.phase !== 'spinning') { const u = await api('me'); setBalance(u.balance); paintBets(u.bets); }
  });
}
function signedOut() {
  me = null; table = null; events?.close();
  $('#auth').hidden = false; $('#app').hidden = true; $('#wallet').hidden = true;
}
$('#logout').onclick = run(async () => { await api('logout', {}); signedOut(); });

/* tabs and chips */
function tabs() {
  const names = ['Roulette', 'Slots', 'Blackjack', 'Account', ...(me.role === 'admin' ? ['Admin'] : [])];
  const show = name => {
    document.querySelectorAll('section').forEach(s => { s.hidden = s.dataset.tab !== name; });
    [...$('#tabs').children].forEach(b => b.setAttribute('aria-pressed', b.textContent === name));
    $('#chipbar').hidden = name === 'Account' || name === 'Admin';
    if (name === 'Admin') loadUsers();
    if (name === 'Account') run(async () => { me = await api('me'); account(); })();
    note('');
  };
  $('#tabs').replaceChildren(...names.map(n => { const b = el('button', n); b.onclick = () => show(n); return b; }));
  show('Roulette');
}
for (const v of [10, 50, 100, 500]) {
  const b = el('button', v); b.setAttribute('aria-pressed', v === chip);
  b.onclick = () => { chip = v; $('#chipbar').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); };
  $('#chipbar').append(b);
}

/* roulette */
const REDS = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const colour = n => (n === 0 ? 'z' : REDS.includes(n) ? 'r' : 'b');
const spots = {};
function spot(parent, key, cls) {
  const b = el('button', key, cls);
  b.onclick = run(async () => { const r = await api('roulette', { key, amount: chip }); setBalance(r.balance); paintBets(r.bets); note(''); });
  spots[key] = b; parent.append(b);
}
for (let n = 0; n <= 36; n++) spot($('#grid'), String(n), colour(n));
['1st 12', '2nd 12', '3rd 12', '1-18', 'even', 'red', 'black', 'odd', '19-36'].forEach(k => spot($('#outside'), k));
function paintBets(bets) {
  for (const [k, b] of Object.entries(spots)) bets[k] ? (b.dataset.stake = bets[k]) : delete b.dataset.stake;
}
function paintTable() {
  $('#online').textContent = `${table.online} online`;
  const n = table.result;
  $('#result').textContent = table.phase === 'betting' ? 'Place your bets' : table.phase === 'spinning' ? 'Spinning…' : `${n} ${{ r: 'red', b: 'black', z: 'green' }[colour(n)]}`;
  $('#history').replaceChildren(...table.history.map(h => el('span', h, colour(h))));
  const rows = table.phase === 'result' ? table.winners.map(w => [w.name, `won ${fmt(w.win)}`]) : table.bets.map(b => [b.name, fmt(b.total)]);
  $('#tablebets').replaceChildren(...rows.map(([a, b]) => { const li = el('li'); li.append(el('span', a), el('span', b)); return li; }));
  Object.values(spots).forEach(b => { b.disabled = table.phase !== 'betting'; });
}
setInterval(() => {
  if (!table) return;
  const s = Math.max(0, Math.ceil((table.endsAt - Date.now() - skew) / 1000));
  $('#clock').textContent = table.phase === 'betting' ? `Bets close in ${s}s` : table.phase === 'spinning' ? 'No more bets' : `Next round in ${s}s`;
}, 250);

/* slots */
const showBoost = () => {
  const b = me.boost;
  $('#boost').textContent = b.spins ? `Welcome boost: wins pay ${b.percent}% extra for ${b.spins} more spins (stakes up to ${b.maxStake}).` : '';
};
const SYM = ['7', 'BAR', '★', '♣', '♦', '♥'];
$('#spin').onclick = run(async () => {
  $('#spin').disabled = true;
  try {
    const r = await api('slots', { stake: chip });
    note('Spinning…');
    await new Promise(ok => setTimeout(ok, 600));
    [...$('#reels').children].forEach((d, i) => { d.textContent = SYM[r.reels[i]]; });
    me.boost.spins = r.boostSpins; showBoost(); setBalance(r.balance); note(r.win ? `You get ${fmt(r.win)} chips back.` : 'No match this time.');
  } finally { $('#spin').disabled = false; }
});

/* blackjack */
const cardEl = c => (c ? el('div', c, 'card' + (/[♥♦]/.test(c) ? ' red' : '')) : el('div', '', 'card back'));
const bj = a => document.querySelector(`[data-bj=${a}]`);
function buttons(h) {
  const live = h && !h.done;
  bj('deal').disabled = !!live; bj('hit').disabled = bj('stand').disabled = !live; bj('double').disabled = !(live && h.canDouble);
}
function paintHand(h) {
  $('#dh').replaceChildren(...h.dealer.map(cardEl)); $('#ph').replaceChildren(...h.player.map(cardEl));
  $('#dt').textContent = h.dealerTotal; $('#pt').textContent = h.playerTotal; buttons(h);
}
for (const a of ['deal', 'hit', 'stand', 'double']) bj(a).onclick = run(async () => {
  const h = await api('blackjack', { action: a, stake: chip });
  setBalance(h.balance); paintHand(h); note(h.result ? `${h.result}${h.win ? ` You get ${fmt(h.win)} back.` : ''}` : '');
});

/* account */
function account() {
  const parts = [`Daily loss limit: ${me.lossLimit === null ? 'none' : fmt(me.lossLimit)}. Lost today: ${fmt(me.lossToday)}.`];
  if (me.pendingAt) parts.push(`Your new limit starts ${new Date(me.pendingAt).toLocaleString()}.`);
  if (me.excludedUntil > Date.now()) parts.push(`On a break until ${new Date(me.excludedUntil).toLocaleString()}.`);
  if (me.status !== 'active') parts.push(`Account status: ${me.status}.`);
  $('#limits').textContent = parts.join(' ');
}
$('#limitform').onsubmit = run(async e => {
  e.preventDefault();
  const v = e.target.limit.value;
  me = await api('limit', { limit: v === '' ? null : Number(v) }); account(); note('Limit saved.');
});
let armed = false;
$('#exclude').onclick = run(async () => {
  if (!armed) { armed = true; note('Press Start break again to confirm.'); setTimeout(() => { armed = false; }, 5000); return; }
  armed = false; me = await api('exclude', { days: Number($('#days').value) }); account(); note('Your break has started.');
});
const row = cells => { const tr = el('tr'); cells.forEach(c => { const td = el('td'); td.append(c); tr.append(td); }); return tr; };
$('#loadhistory').onclick = run(async () => {
  const list = await api('history');
  $('#txs').replaceChildren(...list.map(t => row([new Date(t.ts).toLocaleString(), t.kind, fmt(t.delta), fmt(t.balance)])));
});

/* admin */
const loadUsers = run(async () => {
  const list = await api('admin/users');
  $('#users').replaceChildren(...list.map(u => {
    const toggle = el('button', u.status === 'active' ? 'Suspend' : u.status === 'pending' ? 'Approve' : 'Restore');
    toggle.onclick = run(async () => { await api('admin/status', { id: u.id, status: u.status === 'active' ? 'suspended' : 'active' }); await loadUsers(); });
    const add = el('button', '+1,000');
    add.onclick = run(async () => { await api('admin/chips', { id: u.id, delta: 1000 }); await loadUsers(); });
    return row([u.name, u.status, fmt(u.balance), toggle, add]);
  }));
});
$('#loadusers').onclick = loadUsers;

api('me').then(signedIn).catch(() => {});
