# Marigold Club

Multiplayer casino prototype with **play chips**: shared roulette table, slots, blackjack, player accounts, admin panel.
No external packages. Needs Node 22.13 or newer.

## House share
Slots return 70% over the long run (house keeps 30%). Boosted spins return 98%.
Roulette (2.7% house share) and blackjack follow standard rules.
These are averages over many bets, not a fixed cut of each one.

## Run on your computer
1. Install Node.js from nodejs.org.
2. Open a terminal in this folder.
3. Run `node src/server.js` and open http://localhost:3000

To create an admin, set `ADMIN_USER` and `ADMIN_PASSWORD` (10+ characters) before the first start.

    ADMIN_USER=boss ADMIN_PASSWORD='choose-a-long-one' node src/server.js        # Mac / Linux
    $env:ADMIN_USER="boss"; $env:ADMIN_PASSWORD="choose-a-long-one"; node src/server.js   # Windows PowerShell

`npm test` runs the tests. `npm run load -- 1000` simulates 1,000 players.

## Put it online
Use a host that runs a long-lived server with a persistent disk (a VPS, or a container service with a volume).

    docker build -t marigold .
    docker run -d -p 127.0.0.1:3000:3000 -v marigold:/data -e SECURE_COOKIE=true -e TRUST_PROXY=true marigold

Put an HTTPS proxy (Caddy, Nginx, Cloudflare) in front. Run exactly **one** copy. Back up the database.

## Settings
| Variable | Default | Meaning |
|---|---|---|
| MIN_AGE | 21 | Youngest age allowed |
| REQUIRE_APPROVAL | false | New players can't bet until an admin approves them |
| START_CHIPS | 300 | Free chips for new accounts |
| BOOST_SPINS / BOOST_PERCENT / BOOST_MAX_STAKE | 20 / 40 / 50 | Welcome boost on slots, shown to the player |
| MAX_BET / MAX_ROUND | 500 / 5000 | Per bet / per roulette round |
| SECURE_COOKIE | false | Set true when served over HTTPS |
| TRUST_PROXY | false | Set true only behind your own proxy |
| COUNTRY_HEADER | off | Header your CDN sets, e.g. `cf-ipcountry`. Turns on country blocking |
| BLOCKED_COUNTRIES | IN | Comma-separated codes. Unknown country is also blocked |
| AUTH_PER_MIN | 20 | Sign-in attempts per IP per minute |
| BET_MS / SPIN_MS / SHOW_MS | 20000 / 5000 / 5000 | Roulette timing |

Country blocking only works if players cannot reach the server except through the CDN, and VPNs get past it.

## Before any real money (not built)
- A licence that covers online casino play where the players are, confirmed with the regulator
- Real identity, age and location verification (date of birth here is self-declared)
- Payment provider, deposits, withdrawals, anti-money-laundering monitoring
- Independent certification of the random number generator and games
- Stronger admin security (two-step login, stored audit trail), password reset
- PostgreSQL and a shared message service to run on more than one server
- Security testing by a third party
