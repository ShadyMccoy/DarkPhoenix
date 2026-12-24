# Contributing to DarkPhoenix

Start with [CLAUDE.md](CLAUDE.md). Its rules are not optional. The short version:

1. **Write the failing test first.** Acceptance criteria live in tests only.
2. **Assert economic outcomes, not survival.** Include a plan-vs-actual check
   and a body check against `src/sizing.ts`.
3. **Sizing is solved once.** Every body comes from `src/sizing.ts`. Never add a
   second sizing site.
4. **Economic formulas live in `src/primitives.ts`.** Never reimplement one.
5. **Always `npm run build` before any integration run.** Those tests measure
   `dist/main.js`, not your working tree.
6. **Fresh sandbox:** `npm run setup:test-env`, then `npm run probe:mockup`,
   before trusting any integration result.
7. **Gate:** `npm run test:fast` on feature branches; `npm run test:central` runs centrally and `npm run test-integration` when the milestone needs it.
8. **Measured over vibes:** any tempo or throughput claim under ~30% needs
   multiple draws.
