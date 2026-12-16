# Runs inside the copy's server container (bench-on-dell.sh feeds it to bash over stdin).
# The first run reseals the secrets; later jobs in the same copy leave --reseal-secrets out.
cd /app
export PORT=3299
bun scripts/bench-endpoints.ts --reseal-secrets --only sequential,parallel,decide --reps 5 --parallel 1,4,8 --json /tmp/bench-base.json
bun scripts/bench-endpoints.ts --only loaded,push --parallel 1,2,4 --reps 5 --json /tmp/bench-loaded.json
bun scripts/bench-endpoints.ts --only loaded --parallel 4 --reps 4 --without /sessions
bun --cpu-prof --cpu-prof-md --cpu-prof-dir /tmp/prof scripts/bench-endpoints.ts --only loaded --parallel 2 --reps 3
