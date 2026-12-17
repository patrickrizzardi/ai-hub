cd /app
export PORT=3299
RUN="nice -n 19 bun"
QUIET='\[ACCESS\]|\[YINZER\]|\[HUB\]|Connection to the database'
echo "### host: $(date -u +%T) load $(cut -d' ' -f1-3 /proc/loadavg) cpus $(nproc)"
echo "### 1 endpoints, each request alone"
$RUN scripts/spike-2987.ts --phase endpoints --reps 7 --reseal-secrets 2>&1 | grep -vE "$QUIET"
echo "### 2 rates in the live data"
$RUN scripts/spike-2987.ts --phase rates 2>&1 | grep -vE "$QUIET"
echo "### 3 simulated browsers, no background work"
$RUN scripts/spike-2987.ts --phase browsers --browsers 1,2,4 --seconds 60 2>&1 | grep -vE "$QUIET"
echo "### 4 two browsers with the background sweeps running, CPU-profiled"
rm -rf /tmp/prof
nice -n 19 bun --cpu-prof --cpu-prof-md --cpu-prof-dir /tmp/prof scripts/spike-2987.ts --phase browsers --browsers 2 --seconds 90 --with-workers 2>&1 | grep -vE "$QUIET"
for report in /tmp/prof/*.md; do head -45 "$report"; done
echo "### 5 each background sweep alone (idle is the process's own floor, subtract it)"
for name in idle countWorker triggerSweep scheduleSweep noteExpiry imageSweep proofCleanup runWatch detachedSsh resourceSampler verdictSweep; do
  $RUN scripts/spike-2987.ts --phase worker --name $name --seconds 65 2>&1 | grep -E "^$name "
done
echo "### done $(date -u +%T)"
