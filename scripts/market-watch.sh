#!/usr/bin/env bash
# Save a few goods every 6 minutes until the next :33, then commit and push. 5 goods is 50 of the 60 requests an hour.
cd "$(dirname "$0")/.." || exit 1
end=$(( ($(date +%s) - 33 * 60) / 3600 * 3600 + 3600 + 33 * 60 ))
saved=0 failed=0
while true; do
  if node scripts/market-snapshot.js energy O L K X; then saved=$((saved + 1)); else failed=$((failed + 1)); fi
  [ $(( $(date +%s) + 360 )) -ge "$end" ] && break
  sleep 360
done
echo "saved $saved, failed $failed"
git add -f records/market/*.json.gz
git commit -qm "records: market snapshots to $(date -u +%FT%H:%MZ)

Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01GGYELHQJSvYmB6xcp991dk" && git push -q origin claude/eager-pascal-o4m0ub
