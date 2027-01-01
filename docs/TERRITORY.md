# Land, neighbours and trade: napkin sums (2027-01-01)

Worked out in a talk with the owner. Nothing here is ruled, built or run in a gym. Prices are mean daily averages on
shard0 for 26 to 31 December (energy 140, H 414 credits). Worth of minerals: `docs/MARKET.md`, "Minerals of the keeper core".

## Empty land or neutral neighbours

- **Keeping land empty.** GCL limits the rooms we own, not the ones we mine: a reserved source gives 10 a tick like an
  owned one. Four full-size attackers cost about 50,000 energy before boosts. A two-source room gives up to 20 a tick
  before costs, so the army pays back in about 2,500 ticks. Young rooms are cheapest to clear: no tower until level 3.
- **Letting a neutral in.** It digs the mineral of its room, which needs an extractor and so level 6, on its own GCL and
  CPU, and sells it nearby. Our gain is only the saving against buying further away.
- **Rule of thumb:** keep the rooms we can mine, welcome neutrals beyond them.
- **Seen (owner):** Tigga, shard2, sends an army at once against any claim nearby. It cleared 11 young rooms of ours.

## Credits join rooms that are far apart

Credits cross any distance free. Room A sells to its neighbour, room B buys from its own. Share of A's energy that reaches
B, with a trading partner 5 rooms from each and no gap between buying and selling price:

| Apart | Sent directly | Through credits |
|---|---|---|
| 5 rooms | 87% | 73% |
| 30 rooms | 61% | 73% |
| 60 rooms | 54% | 73% |

Credits still win at 30 rooms while the price gap is under about 17%, at 60 under about 27%. Both ends need a terminal
(level 6), and both need a trader close by, which is what empty land takes away.

**Batteries** (factory, level 7): 600 energy packs into 50 and unpacks into 500. Over 30 rooms 79% arrives, against 61% raw.

## The ring round a keeper core

- 16 rooms of a sector wrap its nine middle rooms; four are corners that touch the core only diagonally.
- The core holds 27 sources of 4,000, about 360 energy a tick before guards.
- On 1 January we owned 13 of the 16 round W5S25. Free then: W5S23, W7S23, W7S24.
- Nobody was digging energy there, nor in the two Tigga cores looked at on shard2 (W15S15, W15S25): all 81 sources were
  full. In those two, 8 of 18 minerals were partly or fully dug. One snapshot, and who dug them was not seen.

## Dropping a room and claiming another

The idea (owner): late in the game, leave a room while its mineral refills, and dig another.

- A big miner empties 70,000 in about 10,500 ticks and the refill takes 50,000, so the deposit rests most of the time.
- The room falls to level 0. Buildings stand but are off until the level allows them; the extractor and terminal need
  level 6, which costs 1.8 million energy. That is about 26 energy per unit of mineral from one full deposit.
- That energy also counts for GCL, and below level 8 there is no cap of 15 a tick. So it suits an empire with energy to
  spare, rooms near enough to feed the climb, and land where nobody wrecks the empty room.

## To find out first

1. CPU to spare across our rooms. It decides whether minerals and boosts matter yet.
2. How well young rooms can be held: W9S27, diagonal to W8S26, is a level 8 room of another player.
