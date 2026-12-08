#!/usr/bin/env bash
# Boots the AI Hub on a throwaway database for a Bombadil run. Scratch lives in /tmp/bomb-run.
# Usage: boot.sh up | down
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
scratch=/tmp/bomb-run
api=http://127.0.0.1:3200/api/v1
origin=http://127.0.0.1:5173

startGroup() { # name, then command run in its own process group
  local name="$1"; shift
  : > "$scratch/$name.pgid"
  setsid sh -c 'echo $$ > "$1"; shift; exec "$@"' sh "$scratch/$name.pgid" "$@" > "$scratch/$name.log" 2>&1 < /dev/null &
  for _ in $(seq 50); do [ -s "$scratch/$name.pgid" ] && break; sleep 0.1; done
}

stopGroup() {
  local name="$1"
  [ -s "$scratch/$name.pgid" ] || return 0
  local pgid; pgid="$(cat "$scratch/$name.pgid")"
  kill -TERM -- "-$pgid" 2>/dev/null || true
  for _ in $(seq 30); do kill -0 -- "-$pgid" 2>/dev/null || return 0; sleep 0.2; done
  kill -KILL -- "-$pgid" 2>/dev/null || true
}

if [ "$1" = down ]; then
  stopGroup vite; stopGroup server
  : > "$scratch/server.pgid"; : > "$scratch/vite.pgid"
  [ -s "$scratch/dbname" ] && (cd "$here" && bun db.ts drop "$(cat "$scratch/dbname")")
  exit 0
fi

rm -rf /tmp/bomb-run/projects /tmp/bomb-run/worktrees /tmp/bomb-run/toolchains
mkdir -p "$scratch"/{projects,worktrees,toolchains,bin}
if [ ! -x "$scratch/bin/bombadil" ]; then
  curl -sSL -o "$scratch/bin/bombadil" https://github.com/antithesishq/bombadil/releases/download/v0.8.1/bombadil-x86_64-linux
  echo "5a776ff47bf7408dda3878abd13b8e7757bdf05ec3a7249fcb95b9764181023f  $scratch/bin/bombadil" | sha256sum -c -
  chmod +x "$scratch/bin/bombadil"
fi

name="aihub_shot_$(openssl rand -hex 4)"
echo "$name" > "$scratch/dbname"
(cd "$here" && bun db.ts create "$name")

export POSTGRES_USER="$DB_ADMIN_USER" POSTGRES_PASSWORD="$DB_ADMIN_PASSWORD" POSTGRES_DB="$name" \
  DRAGONFLY_URL="$REDIS_URL" PROJECTS_ROOT="$scratch/projects" WORKTREES_ROOT="$scratch/worktrees" \
  TOOLCHAINS_ROOT="$scratch/toolchains" WS_ALLOWED_ORIGINS="$origin" RATE_LIMIT_MAX="${RATE_LIMIT_MAX:-100000000}"
SECRETS_ENCRYPTION_KEY="$(bun -e "console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'))")"
export SECRETS_ENCRYPTION_KEY
(cd "$repo" && bun run migrate > "$scratch/migrate.log" 2>&1)
cd "$repo/server" && startGroup server bun main.ts
hub-wait --until "curl -fsS $api/health" --pid "$(cat "$scratch/server.pgid")"

cd "$repo/client"
bunx vite build --outDir "$scratch/dist" --emptyOutDir > "$scratch/build.log" 2>&1
HUB_API_ORIGIN=http://127.0.0.1:3200 HUB_MEDIA_ORIGIN=http://127.0.0.1:3201 \
  startGroup vite bunx vite preview --outDir "$scratch/dist" --port 5173 --strictPort
hub-wait --until "curl -fsS $origin/api/v1/health" --pid "$(cat "$scratch/vite.pgid")"

: > "$scratch/cookies"
post() { curl -fsS -b "$scratch/cookies" -c "$scratch/cookies" -H "Origin: $origin" -H 'content-type: application/json' -d "$2" "$api/$1" > /dev/null; }
post auth/signup '{"name":"Spike","email":"spike@example.com","password":"spikePassw0rd!long"}'
post projects '{"name":"Demo project"}'
post projects '{"name":"Second project"}'
post agents '{"name":"Alice","definition":"You are Alice.","defaultModel":"sonnet","defaultEffort":"medium","tools":[]}'
post agents '{"name":"Bob","definition":"You are Bob.","defaultModel":"opus","defaultEffort":"high","tools":[]}'
post runbooks '{"name":"Runbook one","content":"Do things.","description":"d"}'
post tasks '{"title":"First card","status":"queued"}'
post tasks '{"title":"Second card","status":"backlog"}'
awk '$6=="hub_session"{print $7}' "$scratch/cookies" > "$scratch/session"
echo "up: db=$name session saved"
