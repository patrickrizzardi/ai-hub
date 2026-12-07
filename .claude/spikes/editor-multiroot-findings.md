# Spike: one editor per project, every worktree as a multi-root workspace

<!-- cspell:words openvscode bwrap nsenter userns -->

For Patrick and Tessa. Run on 2026-12-07, in the hub's agent session on branch `spike/editor-multiroot`.
Scripts and fixture: `.claude/spikes/editor-multiroot/` (`fixture.sh` builds the repos; the `.mjs`
files drive Chromium through Playwright 1.65.0; `start.sh` starts the server).

## Read this first: nothing here ran under bwrap

My session is already inside a user namespace at the maximum nesting depth, so bwrap cannot start in it:

```
$ bwrap --ro-bind / / --unshare-all --die-with-parent -- /usr/bin/id
bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)
$ unshare -U id
unshare: unshare failed: No space left on device
```

(`/proc/self/uid_map` = `1000 0 1`, all capability sets 0, NoNewPrivs 1, Seccomp 2; `max_user_namespaces`
is 2147483647, so it is depth, not a limit.) Patrick chose option B: run openvscode-server natively
(v1.109.5, tarball sha256 `b433bf4f…8363` verified with `sha256sum -c`: OK), with no mount namespace.
So **every kernel claim (`--ro-bind` read-only, EROFS, mount propagation, live bind) is "predicted from
code", not run.** Each answer below carries one of three labels: **RUN (not under bwrap)**,
**CODE (predicted from code, not run)**, **UNANSWERED**.

Fixture: `/tmp/fx/repos/1.git` (bare) with worktrees `wt-owner`, `wt-agentA`, `wt-agentB` (flat
siblings, one shared git dir, as `WORKTREES_ROOT/.repos/<projectId>.git` is today), and a
`.code-workspace` file naming the three.

## Answers

| Q | Answer | Label |
| - | ------ | ----- |
| 1 UI | Multi-root works: explorer, file open, search, Source Control across 3 worktrees | RUN (not under bwrap) |
| 1 binds | One rw cwd + others in `binds` with `readOnly: true` is what `sandboxArgs` already does | CODE |
| 2 live attach | VS Code side: yes, by rewriting the workspace file. Kernel side: unknown | RUN (UI) / CODE (mounts) |
| 2 relaunch cost | ~2 s to usable in the browser (native); tabs, scroll, unsaved buffers survive; terminal does not. Only if the workspace-file path is stable | RUN (not under bwrap) |
| 3 flip | Not run. By design needs a relaunch; one unproven route named below | CODE |
| 3 weak option | `readonlyInclude` blocks the editor, not the terminal; `readonlyFromPermissions` is a click away from writable | RUN (not under bwrap) |
| 4 saves | Ownership/permissions fine, agent sees content at once | RUN (files) + CODE (sandbox) |
| 5 origin | List below | CODE (read only) |

### Q1. Multi-root (RUN, not under bwrap)

`start.sh <user-data-dir> <port>` runs the server with `--default-workspace <file>` instead of
`--default-folder` (every other flag as `launch.ts serverArgs`). `d1.mjs`:

```
workbench+explorer ms 3300
explorer rows ["owner","src","README.md","agentA","src","README.md","untracked.txt","agentB","src","README.md"]
```

`d2.mjs` (quick open by name, search, Source Control):

```
quickopen results ["untracked.txt agentA, file results"]
tabs ["Walkthrough: Setup VS Code Web, preview","untracked.txt"]
search rows ["2 matches in folder root wt-owner, ...","... needleOwner ...","2 matches in folder root wt-agentA, ...","... needleAgentA ...","1 matches in folder root wt-agentB, ..."]
scm rows ["owner Git",..."a.ts, Modified, src","agentA Git",..."untracked.txt, Untracked","a.ts, Modified, src","agentB Git",...]
```

Each root is a separate Git repository in the Source Control view, with its own branch (`br-owner`,
`br-agentA`, `br-agentB`) and its changes. Search groups results per root. File names in quick open
carry the root's name ("agentA").

CODE: `sandboxArgs` takes `binds: {path, readOnly}[]` (each becomes `--ro-bind p p` or `--bind p p`) and
`cwd` as the rw project directory, so one writable worktree and N read-only ones need no change to
`sandboxArgs`; only `launch.ts prepare` builds the list. All worktrees of a project share one
`gitDir` (`.repos/<projectId>.git`), already bound read-only, so no extra bind for git. Not run: that
git inside the sandbox resolves each worktree's `.git` file (an absolute path into `.repos`) to the
read-only bind; the single-root spike (`editor-seam-findings.md`) proved it for one worktree.

### Q2. Live attach

**RUN (not under bwrap), the VS Code half.** `live.mjs` starts the server on a workspace file with 3
roots, opens a tab, then (a) creates a fourth worktree with `git worktree add` and appends it to the
workspace file; (b) removes it from the file and runs `git worktree remove`. The page is never
navigated (`navs 1` throughout) and the open tab stays:

```
roots before ["owner","agentA","agentB"] navs 1
roots after ADD to workspace file (no relaunch, no page reload) ["owner","agentA","agentB","late"] navs 1
tabs ["Walkthrough: Setup VS Code Web, preview","long.txt"]
scm repos ["owner Git","agentA Git","agentB Git","late Git"]
roots after REMOVE ["owner","agentA","agentB"] navs 1
scm repos after remove ["owner Git","agentA Git","agentB Git"]
```

(Run with a 1440x2400 viewport: at 900 px high the Source Control list was cut off by the Graph section and the fourth repo was below the fold, which read as missing in two earlier runs. The wait used was 5 s.) So the
editor follows the workspace file with no relaunch and drops a root cleanly. What I did not test:
removing a root that has a file open or a dirty buffer in it.

**CODE, the kernel half (unproven, the open risk).** A mount made after launch is not seen inside the
sandbox: `--unshare-all`, `--disable-userns`, `--cap-drop ALL`, so the sandbox cannot mount, and the
hub's host side cannot add a mount to its namespace with a plain `mount`. What does appear by itself:
a new directory inside a bound folder, since it is the same filesystem tree, not a new mount. So:

- Today's layout is flat: `WORKTREES_ROOT/<uuid>` per worktree and `WORKTREES_ROOT/.repos/<projectId>.git`
  (`worktrees/paths.ts`, `isWorktreePath` admits only a direct child of the root). There is **no
  per-project parent folder**. A single bind of `WORKTREES_ROOT` would show later worktrees, but it
  would expose **every project's worktrees and `.repos`** (every project's full git history, read-only),
  which `docs/editor.md` and `paths.ts` say must not leak. Not acceptable as is.
- A per-project parent (`WORKTREES_ROOT/<projectId>/<uuid>`) bound once would show new worktrees of
  that project and nothing else, `.repos` excluded (it stays a sibling of the project folders, not under
  them). That is a layout change: paths, `isWorktreePath`, `reconcile.ts` sweep, existing rows' `path`,
  and the sandboxes' other callers. Not built, not run.
- With that layout a new worktree would be visible **read-only** (or whatever the parent bind says),
  never rw, until a relaunch: the owner's own rw worktree is a nested `--bind` made at launch. A
  worktree the owner creates after launch is therefore read-only until relaunch. Order matters in
  `sandboxArgs` (parent first, nested rw after); that ordering is how bwrap stacks mounts.
- A single-file bind (the workspace file) keeps the file's inode: if the hub replaces the file with a
  rename, the sandbox keeps seeing the old one. Rewrite it in place, or bind its folder. (bind-mount
  semantics, not run.)
- One route I could not try: the hub is the creator of each sandbox's user namespace, so in principle
  it can `nsenter --user --mount` into the editor's sandbox and bind a new path itself. It depends on
  the hub container's seccomp and capabilities. **A spike in the real compose `server` container would
  answer it.** Unproven.

**RUN (not under bwrap), the relaunch fallback.** `relaunch.mjs`: a persistent Playwright profile (same
browser, same origin `127.0.0.1:3999`), server 1 on base path `/L1` with a fresh user-data dir; open
3 tabs (README.md with an unsaved edit, untracked.txt, long.txt scrolled to line 250 with the cursor
there), a terminal with `export RELAUNCH_MARK=alive; cd /tmp/fx/wt-agentA`; then SIGKILL the server,
start server 2 on `/L2` with another fresh user-data dir (as `launch.ts` does: new launch id, fresh
scratch), and `page.goto('/L2/')`. Autosave off (see the gotcha below).

Workspace file at the **same path** both launches:

```
BEFORE {"tabs":["Walkthrough: Setup VS Code Web, preview","README.md*","untracked.txt","long.txt[active]"],"firstLine":"line 229",...}
launch#2 server ready ms (from start) 150
AFTER  {"tabs":["Welcome, preview","README.md*","untracked.txt","long.txt[active]"],"firstLine":"line 229",...}
TIMING: browser navigate->explorer 2083ms, ->first editor text 2136ms; kill->new server ready 150ms (+1200ms kill wait)
README text after: "# readmeUNSAVED-BUFFER"
terminal after: mark=[] pwd=/tmp/fx/wt-owner
```

Survived: open tabs, the active tab, scroll position and cursor (`line 229` first visible, `Ln 250`),
the **unsaved buffer** (README.md still dirty, text back; it lives in the browser's storage), the
terminal panel being open. Lost: the terminal's shell (a new one in the default folder, `RELAUNCH_MARK`
gone, scrollback gone; `launch.ts` runs the server in the sandbox so every shell dies with it), and
anything a running process held.

Workspace file at a **different path** the second launch (e.g. in per-launch scratch):

```
AFTER {"tabs":["Welcome, preview[active]"],"firstLine":"",...}
README text after: "# readme"
```

**Everything is lost, the unsaved buffer included**: VS Code keys its browser-held state by the workspace's
identity, which is the workspace file's path. **The workspace file must live at a path that is the
same on every launch** (for example under `EDITOR_DATA_ROOT/<projectId>/`, not in the per-launch scratch),
and the origin must be the same too (it is: per origin today, per project in the new design).

Time: 2.1 s from navigation to a usable editor with state back, against a server that is ready in
~0.15 s. The real launch adds the sandbox, relay, project secrets/services/toolchains and the 50 ms
readiness poll; that was not measured here. **UNANSWERED: the real relaunch time under bwrap.**

Gotcha, RUN: the web workbench defaults `files.autoSave` to `afterDelay` (1 s). My first relaunch run
had a "typed, never saved" buffer that was on disk within a second; it is not an unsaved buffer. The
hub's `HUB_DEFAULTS` do not set autosave, so with defaults the loss window for a relaunch is about 1 s
of typing. The table above is from runs with autosave `off`, the worst case.

### Q3. Unlock

**Flip without relaunch: not run (needs bwrap).** CODE: mounts are fixed at launch (see Q2); a flip
needs the same unproven `nsenter` route, so assume **relaunch**. Relaunch costs what Q2 measured:
tabs, scroll, unsaved buffers survive; terminals die. The relaunch path itself (kill, start a new
launch with the flipped bind list) was not run under bwrap.

**Weak option, RUN (not under bwrap)** (`d3.mjs`, `d4.mjs`, `d5.mjs`, workspace
`ws-readonly.code-workspace`): agentA's folder in `files.readonlyInclude`, agentB's files `chmod a-w`
with `files.readonlyFromPermissions: true`, owner as the control.

| Case | Editor | Disk after |
| ---- | ------ | ---------- |
| `readonlyInclude` file | typing refused: "Editor is read-only because the file was set read-only via settings. Click here …" | unchanged |
| `readonlyFromPermissions` file (mode 444) | **typing allowed**; Ctrl+S gives "Failed to save 'README.md': File is read-only. Select 'Overwrite' to attempt to make it writeable." | unchanged until Overwrite |
| …then **Overwrite** | works: `disk "export const needleAlpha = 1;\n// EDIT-overwrite" mode 644` (chmod'd by the editor) | **written** |
| `readonlyInclude` file, palette "File: Set Active Editor Writeable in Session" then save | works | `"new\nEDIT-session-writeable"` |
| integrated terminal in the `readonlyInclude` folder: `echo TERM-A >> untracked.txt`, `echo … > created-by-term.txt`, `rm -f README.md` | **all succeed** | appended, created, deleted |

So: `readonlyInclude` only stops accidental typing in the editor; the owner can lift it per editor with
one command or click, and the terminal ignores it entirely (the terminal is a plain shell). The
permission-based option is bypassed by the Overwrite button because the editor's user owns the
files. Neither is a boundary; both would need the kernel read-only bind to mean anything. A nice side
effect to know: `readonlyInclude` plus "Set Active Editor Writeable in Session" is a per-file, no-relaunch
unlock **in the UI only**, which does nothing against the terminal.

### Q4. Saves into an agent worktree

RUN (files): files the editor's server and its terminal wrote into `wt-agentA` are `-rw-r--r-- 1 1000
1000` (the server's uid, umask 022); an editor save of an existing file kept its owner and a chmod'd
file came back 644. CODE: the agent sandbox and the editor sandbox are the same recipe: one `--unshare-user`
with no `--uid`/`--gid` (`grep` finds neither in `server/modules`), so bwrap keeps the caller's uid
(the hub's, `bun` = 1000) inside; the agent and the editor are the same uid, so an agent can read, write
and delete whatever the editor saved. The worktree is a bind of the same directory (`--bind cwd cwd`),
not a copy, so the agent sees the new content at once. Nothing in `worktrees/` or `editor/` chowns or
chmods. Not run: an agent sandbox against a file saved from an editor sandbox. One thing that is not
a permissions problem: a saved file changes the agent's working tree under it, and agent-side git
tools see it as the agent's own uncommitted change.

### Q5. Origin per project: what keys on worktreeId (CODE, read only)

Would change to key on projectId:

- **Origin**: `editors.ts worktreeOrigin(base, worktreeId)` → `` `${protocol}//w${worktreeId}.${host}` ``
  and `originOfWorktree`. The only place the host is built; make it `p<projectId>.`. The proxy
  (`proxy.ts routeFor`) compares the Host header with `hostOf(route.origin)` and the websocket Origin with
  `route.origin`, so it needs **no code change**, only its comments. Sign-in has no host logic.
- **Registry**: `editors.ts` `byWorktree: Map<number, Editor>` (one editor per worktree) becomes
  one per project; `withLock(worktreeId)`, the `open`, `statusOf`, `readyLaunch`, `stop`,
  `stopWorktreeEditor(worktreeId)` and `stopOne` are all keyed by worktree id; `Editor.worktreeId`;
  `EditorsOptions.place(userId, projectId, worktreeId)` and `origin(worktreeId)`.
- **Place**: `placeOfWorktree` finds one worktree row; it becomes "all live worktrees of the project"
  (the owner's rw, the agents' ro), each checked like today (`isWorktreePath`, folder exists, not being
  removed), plus the one `gitDir`. `Place` / `EditorLaunch.worktree` ({path, gitDir, sessionId})
  becomes a list plus one `gitDir`.
- **Launch** (`launch.ts`): `worktreeId` on `EditorLaunch`; `--default-folder` → `--default-workspace`;
  `cwd` for `sandboxArgs` and `spawn`; `projectAccess` passes `sessionId: worktree.sessionId` for
  session-scoped service databases and `sessionId: \`editor:${launch.worktreeId}\`` to
  `prepareLaunchToolchains` (a per-worktree toolchain lease): both need a project answer (the owner's
  worktree has no session, `sessionId` is null); log lines `The editor of worktree N …`.
- **API** (`shared/validation/Editor.ts`, `transport/http/editor.ts`): `EditorViewSchema.worktreeId`,
  `EditorOpenSchema { worktreeId }`, `POST /projects/:id/editor { worktreeId }`,
  `GET|DELETE /projects/:id/editor/:worktreeId`, `POST …/:worktreeId/ticket`; and `RowUpdated`'s
  `editor` kind carries the view.
- **Removal** (`worktrees/lifecycle.ts:611`): `stopWorktreeEditor(row.id, …)` on every worktree removal
  would stop the whole project's editor; it needs "a root went away" (rewrite the workspace file, or
  stop only when the removed worktree is the editor's rw one).
- **Client**: `features/editor/api/queries.ts` (`editorKeys.view(projectId, worktreeId)`, the open,
  ticket and stop calls), `api/cache.ts` (`swapEditor`, `openAnswer`), `ProjectEditor.tsx`,
  `components/WorktreePicker.tsx` (the picker becomes a root list or goes), the hub bar's git and
  changes (`GET /worktrees/:id/changes`, publish and commit routes, are worktree-keyed on purpose).
- **Docs and tests**: `docs/editor.md` ("An origin per worktree", "Lifecycle"), `docs/lan.md` (the
  `w<id>` wording; the wildcard DNS and certificate already cover any label), tests
  `server/test/editor.test.ts`, `editor-signin.test.ts`, `editors.test.ts`, `ProjectEditor.test.tsx`.

Does **not** key on worktreeId and needs no change: the launch id and the `hub_editor` cookie
(`Path=/<launchId>/`), tickets and editor sessions (`signIn.ts` binds user + launch + hub session), the
proxy's checks and socket pinning, the idle keeper (leases per launch), settings sync (per user, a delta),
and the extensions folder (already per project). Worth knowing: today a worktree's relaunch keeps its
origin and so its browser-held VS Code state; per project, the origin is one per project and holds
all the roots' state, and (Q2) that state is only found again if the workspace file path is stable.

## Not answered

- Everything that needs a mount namespace: the kernel read-only on the extra worktrees, EROFS on
  writes, the Source Control view with a read-only `.repos` and several worktrees, the flip, a live
  bind, what a parent bind exposes. Run them in the first build card, in a real launch.
- The real relaunch time (sandbox, relay, secrets, services, toolchains).
- Whether the hub can `nsenter` into an editor's sandbox to add a mount.
- Removing a root that has an open or dirty file in it.
