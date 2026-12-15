// Slots, blackjack and the shared roulette table. Every outcome is decided here, never in the browser.
const G = require('./games');
const { UserError } = require('./db');

function play(db, acc, cfg, rand = G.rand) {
  const { q, tx, move } = db;

  const boostLeft = userId => Math.max(0, cfg.boostSpins - q(
    "SELECT COUNT(*) n FROM ledger WHERE user_id=? AND kind='slots' AND detail LIKE 'stake%'").get(userId).n);

  function slots(userId, stake) {
    // Stakes are multiples of 10 so boosted payouts stay whole numbers.
    if (stake % 10) throw new UserError('Stake must be a multiple of 10');
    return tx(() => {
      acc.assertCanBet(userId, stake);
      // The reels are drawn the same way for everyone. Only the published payout differs during the boost.
      const boosted = boostLeft(userId) > 0 && stake <= cfg.boostMaxStake;
      move(userId, -stake, 'slots', boosted ? 'stake boosted' : 'stake');
      const reels = G.spinReels(rand);
      const base = stake * G.slotMultiplier(reels);
      const win = boosted ? Math.floor(base * (100 + cfg.boostPercent) / 100) : base;
      const balance = win ? move(userId, win, 'slots', 'win ' + reels.join(',')) : acc.getUser(userId).balance;
      return { reels, win, balance, boosted, boostSpins: boostLeft(userId) };
    });
  }

  const loadHand = id => { const r = q('SELECT state FROM hands WHERE user_id=?').get(id); return r && JSON.parse(r.state); };
  const saveHand = (id, h) => q('INSERT OR REPLACE INTO hands(user_id,state) VALUES(?,?)').run(id, JSON.stringify(h));
  const view = (h, done) => h && {
    player: h.player, playerTotal: G.total(h.player), bet: h.bet, done: !!done,
    dealer: done ? h.dealer : [h.dealer[0], null], dealerTotal: G.total(done ? h.dealer : [h.dealer[0]]),
    canDouble: !done && h.player.length === 2,
  };
  function finish(userId, h) {
    if (G.total(h.player) <= 21 && !G.natural(h.player) && !G.natural(h.dealer))
      while (G.total(h.dealer) < 17) h.dealer.push(G.draw(h.shoe, rand));
    const { back, result } = G.settle(h.player, h.dealer, h.bet);
    if (back) move(userId, back, 'blackjack', result);
    q('DELETE FROM hands WHERE user_id=?').run(userId);
    return { ...view(h, true), result, win: back, balance: acc.getUser(userId).balance };
  }
  function blackjack(userId, action, stake) {
    return tx(() => {
      let h = loadHand(userId);
      if (action === 'deal') {
        if (h) throw new UserError('Finish your current hand first', 409);
        acc.assertCanBet(userId, stake);
        if (stake % 10) throw new UserError('Stake must be a multiple of 10');
        move(userId, -stake, 'blackjack', 'stake');
        const shoe = G.newShoe();
        h = { bet: stake, player: [G.draw(shoe, rand), G.draw(shoe, rand)], dealer: [G.draw(shoe, rand), G.draw(shoe, rand)], shoe };
        if (G.natural(h.player) || G.natural(h.dealer)) return finish(userId, h);
      } else {
        if (!h) throw new UserError('No hand in play', 409);
        if (action === 'hit') {
          h.player.push(G.draw(h.shoe, rand));
          if (G.total(h.player) >= 21) return finish(userId, h);
        } else if (action === 'stand') return finish(userId, h);
        else if (action === 'double') {
          if (h.player.length !== 2) throw new UserError('You can only double on two cards');
          acc.assertCanBet(userId, h.bet);
          move(userId, -h.bet, 'blackjack', 'double');
          h.bet *= 2;
          h.player.push(G.draw(h.shoe, rand));
          return finish(userId, h);
        } else throw new UserError('Unknown action');
      }
      saveHand(userId, h);
      return { ...view(h), balance: acc.getUser(userId).balance };
    });
  }
  const currentHand = userId => view(loadHand(userId)) || null;
  return { slots, blackjack, currentHand, boostLeft };
}

// One shared table: betting -> spinning -> result -> next round.
function rouletteTable(db, acc, cfg, onChange, rand = G.rand) {
  const { q, tx, move } = db;
  const state = { round: 0, phase: 'betting', endsAt: 0, result: null, winners: [] };
  let timer = null;

  // A restart voids unsettled rounds and returns every stake.
  function refundOpen() {
    tx(() => {
      for (const b of q('SELECT * FROM roulette_bets').all()) move(b.user_id, b.amount, 'roulette', 'refund round ' + b.round);
      q('DELETE FROM roulette_bets').run();
    });
  }
  function open() {
    state.round = Number(q('INSERT INTO rounds(ts) VALUES(?)').run(Date.now()).lastInsertRowid);
    Object.assign(state, { phase: 'betting', endsAt: Date.now() + cfg.betMs, result: null, winners: [] });
  }
  function close() {
    state.phase = 'spinning';
    state.result = rand(37);
    state.endsAt = Date.now() + cfg.spinMs;
  }
  function settleRound() {
    const won = new Map();
    tx(() => {
      for (const b of q('SELECT * FROM roulette_bets WHERE round=?').all(state.round)) {
        const win = G.roulettePayout(b.key, state.result, b.amount);
        if (win) { move(b.user_id, win, 'roulette', `round ${state.round} ${b.key} -> ${state.result}`); won.set(b.user_id, (won.get(b.user_id) || 0) + win); }
      }
      q('DELETE FROM roulette_bets WHERE round=?').run(state.round);
      q('UPDATE rounds SET result=? WHERE id=?').run(state.result, state.round);
    });
    state.winners = [...won].map(([id, win]) => ({ name: acc.getUser(id).name, win })).sort((a, b) => b.win - a.win).slice(0, 10);
    state.phase = 'result';
    state.endsAt = Date.now() + cfg.showMs;
  }
  function advance() {
    if (state.phase === 'betting') close();
    else if (state.phase === 'spinning') settleRound();
    else open();
    onChange();
  }
  function schedule() {
    timer = setTimeout(() => {
      try { advance(); } catch (e) { console.error('Roulette round failed', e); }
      schedule();
    }, Math.max(0, state.endsAt - Date.now()));
  }
  function bet(userId, key, amount) {
    if (state.phase !== 'betting' || Date.now() >= state.endsAt) throw new UserError('Bets are closed for this round', 409);
    if (!G.isBetKey(key)) throw new UserError('Unknown bet');
    return tx(() => {
      acc.assertCanBet(userId, amount);
      const sum = q('SELECT COALESCE(SUM(amount),0) s FROM roulette_bets WHERE round=? AND user_id=?').get(state.round, userId).s;
      if (sum + amount > cfg.maxRound) throw new UserError(`Round limit is ${cfg.maxRound} chips`);
      const balance = move(userId, -amount, 'roulette', `round ${state.round} ${key}`);
      q(`INSERT INTO roulette_bets(round,user_id,key,amount) VALUES(?,?,?,?)
         ON CONFLICT(round,user_id,key) DO UPDATE SET amount=amount+excluded.amount`).run(state.round, userId, key, amount);
      return { balance };
    });
  }
  function snapshot() {
    const bets = q(`SELECT u.name, SUM(b.amount) total FROM roulette_bets b JOIN users u ON u.id=b.user_id
      WHERE b.round=? GROUP BY u.id ORDER BY total DESC LIMIT 20`).all(state.round);
    // The result is only sent once the spin starts, after betting has closed.
    return { ...state, now: Date.now(), bets, history: q('SELECT result FROM rounds WHERE result IS NOT NULL ORDER BY id DESC LIMIT 12').all().map(r => r.result) };
  }
  const myBets = userId => Object.fromEntries(q('SELECT key,amount FROM roulette_bets WHERE round=? AND user_id=?')
    .all(state.round, userId).map(b => [b.key, b.amount]));

  function start() { refundOpen(); open(); schedule(); }
  const stop = () => clearTimeout(timer);
  return { start, stop, advance, bet, snapshot, myBets, refundOpen, open };
}
module.exports = { play, rouletteTable };
