#!/bin/bash
# The fixture the scripts here expect: one bare repo, three worktrees of it, some changes.
set -e; rm -rf /tmp/fx && mkdir -p /tmp/fx && cd /tmp/fx
git init -q --bare repos/1.git -b main
git clone -q repos/1.git seed 2>/dev/null; cd seed; git config user.email a@b; git config user.name t
mkdir src; echo 'export const needleAlpha = 1;' > src/a.ts; echo '# readme' > README.md; git add .; git commit -qm init; git push -q origin main; cd ..
for n in owner agentA agentB; do git -C repos/1.git worktree add -q -b br-$n /tmp/fx/wt-$n main; done
echo 'export const needleAgentA = 2;' >> wt-agentA/src/a.ts; echo new > wt-agentA/untracked.txt
echo 'export const needleOwner = 3;' >> wt-owner/src/a.ts
seq 1 400 | sed 's/^/line /' > wt-owner/long.txt
chmod a-w wt-agentB/src/a.ts wt-agentB/README.md   # for files.readonlyFromPermissions
