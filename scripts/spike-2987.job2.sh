cd /app
export PORT=3299
QUIET='\[ACCESS\]|\[YINZER\]|\[HUB\]|Connection to the database|Slow request|GitHub'
echo "### host: $(date -u +%T) load $(cut -d' ' -f1-3 /proc/loadavg) cpus $(nproc)"
echo "### A every request of the app shell and the session view, alone and in pages (bench-endpoints)"
nice -n 19 bun scripts/bench-endpoints.ts --only sequential,parallel,push --reps 5 --parallel 1,2,4 2>&1 | grep -vE "$QUIET"
echo "### B sessions: first open, steady, tree, the three largest"
nice -n 19 bun scripts/spike-2987.ts --phase endpoints --reps 7 2>&1 | grep -vE "$QUIET"
echo "### C transcript append cost"
nice -n 19 bun scripts/spike-2987.ts --phase append 2>&1 | grep -vE "$QUIET"
for path in /sessions /agents /rules /library-changes?status=all; do
  echo "### D CPU profile of $path alone, 40 reps"
  rm -rf /tmp/prof
  nice -n 19 bun --cpu-prof --cpu-prof-md --cpu-prof-dir /tmp/prof scripts/spike-2987.ts --phase endpoints --paths "$path" --reps 40 2>&1 | grep -vE "$QUIET"
  for report in /tmp/prof/*.md; do sed -n 1,38p "$report" | cut -c1-230; done
done
echo "### done $(date -u +%T)"
