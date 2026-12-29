# Build-loop queue — SUPERSEDED (historical draft)

> **Superseded (2026-12-28):** The active ranked backlog lives in [`test/backlog/README.md`](test/backlog/README.md). The six claims below were an early unapproved ops-line draft and are kept for history only.

One claim per loop cycle: write the failing scenario, make it pass, run the
gate, compare `npm run record`, commit. Stop when the queue is empty, a change
needs the owner's judgment, or two tries in a row fail.

| # | Claim | Passes when |
|---|---|---|
| 1 | The nearer spawn gets used, and two spawns never over-hire | `test/unit/ops-spawn-choice.test.ts` is green |
| 2 | A miner with no container spends its budget on WORK | `test/unit/ops-mining.test.ts` is green |
| 3 | We can judge a grown colony | `npm run record` includes an RCL4 world with storage |
| 4 | Stored energy gets used | 200,000 in storage staffs more upgraders than an empty one |
| 5 | Upgraders don't run short | once staffed, never below target for more than 100 ticks (seen once) |
| 6 | Energy doesn't rot on the floor | after a level-up, under 1,000 lies on the ground (seen once) |

## Long range (parked, not scheduled)

- Commodities: mine highway deposits, craft in a factory, sell for credits.
  Needs RCL 7. Before building: price the sale against the cost of the haul
  and the factory time, using live market prices. First pass:
  `docs/COMMODITIES.md`.
