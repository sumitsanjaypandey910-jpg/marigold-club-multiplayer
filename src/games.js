// Pure game rules. `rand(n)` returns an integer in [0, n) and is injected so tests can fix outcomes.
const { randomInt } = require('node:crypto');
const rand = n => randomInt(n);

// Slots: [symbol, weight out of 20, total returned per chip for three of a kind]
const SYMBOLS = [['7', 1, 187], ['BAR', 2, 60], ['★', 3, 20], ['♣', 4, 12], ['♦', 5, 6], ['♥', 5, 5]];
const STRIP = SYMBOLS.flatMap((s, i) => Array(s[1]).fill(i));
const spinReels = (r = rand) => [0, 1, 2].map(() => STRIP[r(STRIP.length)]);
function slotMultiplier([a, b, c]) {
  if (a === b && b === c) return SYMBOLS[a][2];
  return [a, b, c].filter(x => x === 5).length === 2 ? 2 : 0;
}

// European roulette (single zero)
const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const OUTSIDE = {
  '1st 12': [3, n => n >= 1 && n <= 12], '2nd 12': [3, n => n >= 13 && n <= 24], '3rd 12': [3, n => n >= 25],
  '1-18': [2, n => n >= 1 && n <= 18], '19-36': [2, n => n >= 19],
  even: [2, n => n > 0 && n % 2 === 0], odd: [2, n => n % 2 === 1],
  red: [2, n => REDS.has(n)], black: [2, n => n > 0 && !REDS.has(n)],
};
const isBetKey = k => typeof k === 'string' && (Object.hasOwn(OUTSIDE, k) || /^([0-9]|[12][0-9]|3[0-6])$/.test(k));
function roulettePayout(key, n, amount) {
  if (Object.hasOwn(OUTSIDE, key)) return OUTSIDE[key][1](n) ? amount * OUTSIDE[key][0] : 0;
  return Number(key) === n ? amount * 36 : 0;
}

// Blackjack: six decks, dealer stands on all 17s, blackjack pays 3:2
function newShoe() {
  const shoe = [];
  for (let d = 0; d < 6; d++) for (const s of '♠♥♦♣')
    for (const r of ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K']) shoe.push(r + s);
  return shoe;
}
const draw = (shoe, r = rand) => shoe.splice(r(shoe.length), 1)[0];
function total(cards) {
  let t = 0, aces = 0;
  for (const c of cards) {
    const r = c.slice(0, -1);
    if (r === 'A') { aces++; t += 11; } else t += Math.min(10, Number(r) || 10);
  }
  while (t > 21 && aces) { t -= 10; aces--; }
  return t;
}
const natural = cards => cards.length === 2 && total(cards) === 21;
function settle(player, dealer, bet) {
  const p = total(player), d = total(dealer);
  if (p > 21) return { back: 0, result: 'Bust. Dealer wins.' };
  if (natural(player) && !natural(dealer)) return { back: Math.floor(bet * 2.5), result: 'Blackjack!' };
  if (natural(dealer) && !natural(player)) return { back: 0, result: 'Dealer has blackjack.' };
  if (d > 21) return { back: bet * 2, result: 'Dealer busts. You win.' };
  if (p > d) return { back: bet * 2, result: 'You win.' };
  if (p === d) return { back: bet, result: 'Push. Stake returned.' };
  return { back: 0, result: 'Dealer wins.' };
}

module.exports = { rand, SYMBOLS, STRIP, spinReels, slotMultiplier, REDS, isBetKey, roulettePayout, newShoe, draw, total, natural, settle };
