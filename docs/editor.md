# Editor

<!-- cspell:words openvscode bwrap -->

Reader: an engineer changing the Editor's server side (`server/modules/editor/`), the owner's git
behind its hub bar (`server/modules/worktrees/ownerChanges.ts`), or the Editor tab
(`client/src/features/editor/`).

The Editor is VS Code in the browser (openvscode-server), one per project, with every live
worktree of the project open as a root of one workspace, run inside that project's sandbox. The
hub starts it on demand for the owner, serves it through a proxy of its own on an origin of that
project's own, and stops it once no browser window has had it open for a while. The tab's design (the frame, the worktree picker, the hub bar, Commit and the close prompt)
is in `docs/design/ui-standards.md`, "## Editor", and `docs/mockups/project-page.html`
(`#editor`); what the client does is under "The tab" below. Placement and every flag below were
proven by the spikes in `.claude/spikes/editor-seam-findings.md` and
`.claude/spikes/editor-multiroot-findings.md`; decided: `git log --grep=editor`.

## Where it runs

One editor per project, started by `launch.ts` inside the same bubblewrap recipe an agent runs
in (`sandbox/bwrap.ts sandboxArgs`, unchanged): its own user, PID and network namespaces, every
capability dropped, `/usr` and `/etc` read-only, a per-launch HOME and `/tmp`, and the egress
relay as its first process. It gets what an agent working in the project gets:

- every live worktree of the project as a root, each at its own path, read-write or read-only
  (below, "Roots and access");
- the project's hub repository (`WORKTREES_ROOT/.repos/<projectId>.git`), read-only beside them;
- the project's typed secrets and its services' variables in its environment, under the hub's
  PATH and HOME, and the services on their sandbox ports; a session-scoped attachment is not
  among them (the editor has no session to make its database for): it gets no variables and no
  lease, and the launch logs a warning naming it. The editor reports no notes to the owner, so the
  warning in the hub's log is where it shows;
- public hosts over the egress proxy, which is how Open VSX's extension downloads arrive;
- the project's toolchains, laid out as a writable launch's (`toolchains/launch.ts launchLayout`).

And seven paths of its own: the VS Code server's install (`/opt/openvscode-server`), read-only; the
project's extensions folder (`EDITOR_DATA_ROOT/<projectId>/extensions`), read-write and kept
between launches; the folder of the project's workspace file
(`EDITOR_DATA_ROOT/<projectId>/workspace`), read-only; a folder in its scratch where it makes its
socket; and a folder in its scratch as its user-data folder (`<scratch>/user-data`), with its
`Machine` folder bound again on top, which holds the owner's settings (below); and the two for live
presence, the project's presence folder (`EDITOR_DATA_ROOT/<projectId>/presence`), read-only, and
the hub's presence extension, bound read-only over `<OPENVSCODE_ROOT>/extensions/hub-presence`
(below, "Live presence in VS Code").

**The repository is read-only on purpose.** A worktree's index and HEAD live in the repository, so
staging and committing fail in the kernel, and VS Code's Source Control view only shows state.
Commits go through the hub's own git tools from the hub bar. A writable repository would let code
in the editor rewrite every branch of the project, the agents' included, and its config and hooks.

**The extensions folder is per project.** A folder shared by two projects would let code in one
install an extension that then runs in the other. Only the `extensions` folder is bound in, never
the project folder above it, so the editor cannot replace it with a link. A project's delete
removes it.

The server runs with these flags: `--socket-path`, `--server-base-path /<launchId>`,
`--without-connection-token` (the socket is reachable only from the hub's process and the sandbox
itself, and the proxy checks the caller first), `--default-workspace <the workspace file>`, `--extensions-dir`,
`--disable-workspace-trust` (the sandbox is the trust boundary; otherwise every worktree opens
behind VS Code's trust modal), `--telemetry-level off`, and `--reconnection-grace-time 300`
(VS Code's default keeps a closed window's extension host for 3 hours). `SHELL` is bash, which the
integrated terminal opens; the image's login shell is sh. `--user-data-dir <scratch>/user-data`
puts the server's settings file where the hub writes it. Everything else the server stores
(extensions' global storage, its logs and history) is in the per-launch scratch and starts fresh
each time.

## Settings

The owner's VS Code settings belong to the user, not the project: one row per user
(`editorSettings`, migration 85), applied to every editor that user opens, in every project
(`settings.ts`).

**Where VS Code keeps them.** openvscode-server's workbench keeps its User settings in the
browser's own storage for the editor's origin, never on the server. Each project's editor has an
origin of its own (below), so those stay in that browser for that project. What the server reads
is its machine settings, `<user-data-dir>/Machine/settings.json`, which the workbench shows as the
Settings editor's **Remote** tab and applies over the User tab. So that file is where the hub's
settings live:

- **At launch**, before the sandbox starts, the hub writes the file: the hub's defaults
  (`HUB_DEFAULTS`: the Dark Modern colour theme, and `chat.disableAIFeatures` on, which hides the
  Chat panel, its title-bar button and Copilot's status item) with the user's row over them, and
  `task.allowAutomaticTasks` off over both, so no root's folder-open task runs by itself while
  workspace trust is off. That one is never read back.
- **The colour theme picker** writes to the Remote settings when they hold the theme, which they
  always do, so a theme picked in the editor is saved. A setting changed on the Settings editor's
  User tab stays in that browser, for that project only, and is not saved; change it on the Remote
  tab.
- **Read back** each time the settings file's folder changes while the editor runs (a change settles for
  300 ms first), and once more after its process ends and
  before its scratch is removed, on every stop (by the owner, idle, a restart for an unlock, lock or attach, the hub's
  shutdown, or the server exiting on its own). A failed read-back is logged and stops nothing.

**What is kept.** The sandbox writes that file, and the row is written into the user's editors of
every other project, so only names with a checked value pass (`settingsSchema.ts`): colour, icon
and product icon themes (the themes the server ships only; one a project installed is not saved),
preferred light and dark themes, zoom (-8 to 9), editor font family (font names only), size (6 to
100), ligatures, weight and line height, tab size (1 to 16), spaces, word wrap, minimap, whitespace,
line numbers, bracket colours, cursor, smooth scrolling, auto save and its delay, trimming and final
newlines, terminal font and size, and compact folders; each a boolean, a number in its range or one
of its setting's choices, at most 60 of them. `chat.disableAIFeatures` is not kept: the hub's
default stands in every editor. Nothing that names a path, a program, its arguments, a shell, a
terminal profile, a task, an environment, a URL or a proxy is on the list, and arrays and objects
are dropped. The file is opened without following a symlink, must be a regular file of at most
256 KB, and is parsed as JSONC; one that is missing, refused or does not parse changes nothing. Its
`Machine` folder and the user-data folder are mount points inside the sandbox, so only the file
itself can be swapped.

**What a sandbox can still do.** Set any listed name to any value its schema accepts, which reaches
the owner's editors of other projects: a bounded cosmetic change (another built-in theme, a font
size in range). A name removed from the file is never removed from the row (an emptied file cannot
wipe it), so "Reset Setting" does not persist; set the value instead, or back to the default, which
leaves the row.

**Two editors at once.** Each running editor keeps the settings it last wrote or saved, and a
read-back saves only what changed against them (names set) onto the row, in one
transaction that locks it; the row is never replaced whole. A value equal to the hub's default is
not stored. A running editor does not see another editor's later changes until it is next
launched.

## How the browser reaches it

The editor listens only on its unix socket. The hub's editor proxy (`proxy.ts`) is a second
listener in the hub's process, on `EDITOR_PORT` (3300 inside the container, published on
`127.0.0.1:${EDITOR_HOST_PORT:-3300}`), that pipes HTTP requests and websocket upgrades byte for
byte to the editor whose launch id starts the path.

**A listener of its own, not a hub route.** YinzerFlow sends a Buffer body base64-encoded, so
fonts, images and extension downloads would arrive corrupt; it buffers every response whole; and it
would make the hub terminate and re-open every websocket (measured by the spike).

**An origin of its own, never the hub's.** The editor serves the project's files as they are: an
`.html` file in the worktree comes back as `text/html` with its scripts, and web extensions run on
the page's origin. On the hub's origin any project file or extension would run as the hub's page and
call the hub's API as the owner.

**An origin per project.** On one origin shared by every editor, a project's page or extension
could read and write another project's editor's browser storage (VS Code's User settings and
workbench state) and script its pages. So each project's editor has a host name of its own:
`p<projectId>.` in front of the host of `EDITOR_PUBLIC_ORIGIN`, with the same scheme and port. With
the default base, project 42's editor is at `http://p42.editor.localhost:3300/<launchId>/`. The
name belongs to the project, not the launch: relaunching a project's editor (an unlock, a lock, an
attach) lands on the origin it had, so what VS Code keeps in that browser for it is still there,
and two projects are always two origins. The worktrees of one project share their editor, so they
share its origin by design: they are one owner's roots of one workspace. Browsers resolve every name under `localhost` to loopback by themselves, with no DNS and no
hosts entry. On the home network (docs/lan.md) the base is `https://edit.redact.digital`
(`EDITOR_DOMAIN`): a wildcard DNS record sends every `p<id>.edit.redact.digital` to Caddy, whose
wildcard certificate covers them, and Caddy passes the Host header on unchanged, which the checks
below match. A base whose host cannot take a label in front (an IP address) is refused: no editor
opens, and the open's error says what to set.

The browser loads the editor in a frame only the hub client's pages may hold (below), signed in
by a cookie of the editor's own host (next section). Before anything reaches an editor, every
request and upgrade passes, in order:

1. the `hub_editor` cookie holds an editor session for the launch id in the path, and the hub
   session it was made from is live; else 401, and a session lookup that fails is 500. The hub's
   own session cookie counts for nothing here (the browser never sends it to an editor's host:
   it is host-only on the hub's own host);
2. the launch id names a ready editor of that user, and the Host header, lowercased with its port,
   is exactly that editor's own host, else 404 with nothing said about either. A launch id asked
   for on another project's host, on the base's bare host, under any other name, or with no Host
   reaches nothing;
3. for an upgrade that sends an Origin: it is that editor's own origin or one of the hub client's
   (`WS_ALLOWED_ORIGINS`), else 403; another project's editor is a foreign page. No Origin is no
   browser, as on the hub's own websocket. The 404 and the 403 come only after the cookie check,
   which only the owner's browser passes, so a page guessing launch ids gets 401 for each;
4. the Cookie and Authorization headers are dropped, so nothing of the hub's sign-in reaches the
   project's code;
5. the connection to the editor's socket is pinned (`socket.ts`).

**The socket connect is pinned.** The socket's folder is writable from inside the editor's
sandbox, so the editor can replace the socket with a symlink, and a connect by path would follow it:
in the spike it reached the services daemon, which holds every project's services and data. The
proxy opens the path with `O_PATH | O_NOFOLLOW`, refuses anything `fstat` does not call a socket,
and connects to `/proc/self/fd/<handle>`, on every connection. A check of the path followed by a
connect to the path is no fix, since the file can be swapped between the two.

Every response gets `Content-Security-Policy: frame-ancestors` naming the hub client's origins and
`'self'`, the project's own editor origin (the workbench frames its own web extension host page,
and every ancestor in the chain must be allowed), beside the editor's own policy, on every response
rather than only HTML, since an SVG or XML file is a document too. Every `Set-Cookie` from the
editor is dropped, on responses and on the answer to a websocket upgrade alike: nothing in the
editor needs a cookie, and every project's host sits under the same base, where a cookie set with a
`Domain` would reach the other projects' editors, which the browser counts as the same site. The
only cookie the proxy sets is its own `hub_editor`.

## Signing in to an editor

The hub's session cookie never reaches an editor's host, so the editor has a sign-in of its
own, a one-time ticket traded for a cookie of that host (`signIn.ts`):

1. When the editor is ready, the tab asks `POST /api/v1/projects/:id/editor/ticket`
   (signed in as every hub route is) and gets the editor's url with `?ticket=<ticket>`. The ticket
   is 32 random bytes, base64url, held in the hub's memory for 30 seconds, good once, and bound to
   the user, that launch and the sign-in session that asked.
2. The frame loads that url. The proxy takes the ticket out of its store whatever happens next, and
   accepts it only unexpired, for the launch in the path, while that sign-in session is live, on
   the editor's own host (else 401, or 404 on another host, and no session is made). It then opens
   an editor session (another 32-byte token, of which the hub keeps only the SHA-256) bound to the
   same three, and answers 302 to the same url without the ticket (`Cache-Control: no-store`,
   `Referrer-Policy: no-referrer`), with the cookie
   `hub_editor=<token>; Path=/<launchId>/; HttpOnly; SameSite=None; Secure; Partitioned` and no
   `Domain`. The ticket ends up in no address bar, history entry or Referer.
3. Every later request and websocket upgrade on that path is signed in by the cookie alone. The
   proxy reads the sign-in session behind it by id at most once every 5 seconds per session, since
   the workbench sends about thirty requests on load. A reload of the frame needs no new ticket; a
   frame mounted again (another project and back, a page reload) asks for one.

Why those attributes: on loopback the hub's page (`localhost`) and an editor (`editor.localhost`)
are two sites, and a cookie set inside a cross-site frame is kept only as `SameSite=None`, which
needs `Secure`. Chromium and Firefox accept `Secure` over plain http on a `*.localhost` host;
`Partitioned` holds the cookie to the hub as the top-level site. WebKit (Safari) keeps no cookie a
cross-site frame sets, whatever its attributes, so on loopback the Editor does not open there: its
frame shows the proxy's 401. Measured per browser in `.claude/spikes/editor-cookie-findings.md`.

On the home network the hub (`hub.redact.digital`) and the editors (`p<id>.edit.redact.digital`)
are one site, `redact.digital`, served over https. The same cookie works there in Chromium, Firefox
and WebKit alike: the frame is same-site, so WebKit keeps it too (Playwright 1.63, all three
engines, through Caddy: ticket, workbench, the editor's websockets, and a sign-out closing them).
Being one site has two costs. The browser sends the hub's `SameSite=Strict` session cookie with any
request an editor page makes to the hub, so the hub's Origin check is what refuses them: a write or
a websocket from an editor's origin gets 403 (measured). And a script on an editor page can write a
cookie for the whole domain, which the browser sends to the hub. On this host the hub's cookie is
`__Host-hub_session`, a name a browser takes only from the hub's own host, and the hub reads no
other (`server/transport/sessionCookie.ts`), so a planted `hub_session` neither signs the browser in
as someone else nor signs the owner out. A page can still flood the domain with cookies until the
hub's requests outgrow its header limit or the browser drops the real one; only a registrable domain
of the editors' own ends that (`.claude/plans/parked.md`, "Editor: the editors share one cookie
scope").

**When the sign-in ends.** A sign-out (`POST /api/v1/auth/logout`), and a password change for every
session of the user but the one that made it (`POST /api/v1/auth/password`), drops that session's
tickets and editor sessions and closes its editor websockets at once, beside the hub's own. Any other end (the
session expiring, its user deleted) fails the cookie at the next request once the 5-second read runs
out, and a sweep every 60 seconds closes the open editor websockets of any session found ended.
A read of the sign-in session that began before its end and finishes after it counts as ended: it
caches nothing, and the request it served starts no editor session and opens no window. A browser
that goes while its request's session is read gets nothing answered or taken: no editor session,
no window, no hold on the editor's idle stop.

Everything is in the hub's process memory, the process that runs both the routes and the proxy; a
restart ends every editor with it, and the owner's next visit mints a new ticket. A user holds at
most 64 editor sessions (a 65th drops their oldest) and the hub at most 1024 (the oldest of the
user holding the most goes first); cached session reads go once 5 seconds old or past the
session's end.

Each proxied websocket is one window of the editor, and an editor takes at most 16 at once (503
past that). The hub's rate limiter does not apply to this listener, so the workbench's burst of
about thirty requests on load never counts against the hub's API; what bounds it is the sign-in
check before any work, the window cap, and the platform's header and request timeouts.

## Live presence in VS Code

The hub shows who is reading or editing which file inside VS Code itself (design: `docs/design/ui-standards.md`,
"## Editor"). There is no network channel and no new sign-in: the hub writes a JSON file, the editor's
sandbox gets its folder read-only, and a small extension watches it.

**The file.** `EDITOR_DATA_ROOT/<projectId>/presence/presence.json`, the contract
`shared/validation/EditorPresence.ts` (valibot):

```
{ version: 1,
  roots:    [{ folder, worktreeId, lane, laneColour, agentName | null, access: 'rw' | 'ro' }],
  presence: [{ worktreeId, path, kind: 'editing' | 'reading', agentName, line | null, at }] }
```

- `roots`: the roots the editor was launched with. `folder` is absolute, the same in the sandbox as on
  the hub; `lane` and `laneColour` are the client's lane for the worktree, worked out by the same code
  (`shared/utils/lanes.ts`); `agentName` is null for the owner's own worktree.
- `presence`: the latest tool call per worktree, path and kind (`liveWork`, `LiveWork.ts`), `path`
  relative to the root, `at` ISO text. The hub leaves expired entries out; the extension also expires
  each by `at` plus its hold (editing 15 s, reading 8 s), so a file the hub can no longer rewrite
  runs out by itself.

**Writing.** `presence/presenceFile.ts` writes a temporary file in the folder and renames it over
`presence.json`, so a reader never sees half a file. The folder is bound, not the file: a rename over a
single bound file would leave the sandbox on the old inode. `presence/presenceFeed.ts` rewrites it on
every presence or root change, at most `PRESENCE_FILE_DEBOUNCE_MS` (200 ms) after the first change,
one write for a burst, one at a time. The launch writes it first (`prepare`), and an editor that cannot
get its file does not start.

**The extension.** `server/modules/editor/extension/` (`extension.ts` for VS Code, `presenceModel.ts`
for everything it decides), a node extension for the server-side extension host, where `fs.watch`
works. It finds the file by `HUB_PRESENCE_FILE` in the server's environment and watches the folder.
It shows:

- a badge on the file in the explorer, tabs and Source Control: ✎ editing (green `#3ecf8e`), ◎
  reading (blue `#7fb6e6`), the tooltip naming the agent, the time and the line, and a dot on every
  folder above it. VS Code joins badges ("✎, M") and takes the colour of the provider registered last,
  so the extension registers again after each repository git opens;
- "✎ FE editing · 2s" after the line the agent last wrote;
- two status bar items for the active file: "Saves to FE", or "Focused: FE · read-only" for a locked
  root, and "✎ FE editing this file" / "◎ FE reading this file" while an agent is in it. A presence
  file that is missing, invalid or unwatchable shows "⚠ Live presence paused" with the reason in its
  tooltip.

Decorations cannot animate: an entry simply goes when its hold runs out, found by a one-second tick
that runs only while an entry is live.

**Packaging.** The source is in the repository; `extension/build.ts` bundles it (Bun, CommonJS, valibot
inside, `vscode` left to the editor) into `EDITOR_DATA_ROOT/builtin/hub-presence-<hash>` once per hub
process. Each launch binds that folder read-only onto `<OPENVSCODE_ROOT>/extensions/hub-presence`, so
the server loads it as a built-in at start and code in the project cannot replace it (the
per-project extensions folder is read-write, which is why it is not there). The Dockerfile makes that
folder: a mount point cannot be created inside the read-only bind of the server's install, so a
launch with no such folder fails and says so. Why not `--builtin-extensions-dir`: the server sets it
to its own folder after reading its arguments.

**No VS Code read-only setting.** The workspace file sets no `files.readonlyInclude`: its lock icon
replaces every file badge, including these. A locked root is read-only in the kernel and says so in
the status bar. Marking the file read-only for the session by command brings the lock back in the
explorer and on the tab, so it is not used.

## Roots and access

The editor's workspace is a VS Code `.code-workspace` file naming every attached root, one folder
per live worktree, the owner's own first, each named after its branch (a read-only one as
"<branch> (read-only)"). It sets no VS Code read-only setting (`files.readonlyInclude`): the lock
icon that gives replaces every file badge, including the presence extension's, so a save into a
locked root fails with VS Code's own error and the status bar item says "read-only". `place.ts` reads the roots: the project's live worktrees (a live status,
no removal begun) whose folder is under `WORKTREES_ROOT` and there; `open` answers 409 when there
is none. `access.ts` decides each root's access, the one authorization decision of the editor:

- **the owner's own worktree is read-write**;
- **an agent's worktree is read-only until the owner unlocks it**, bound with `--ro-bind` by the
  kernel. VS Code's own readonly settings are no boundary: the integrated terminal ignores them, so
  only the bind stops a write from the editor, its terminal and its extensions. The repository is
  read-only for every root, so git status and the Source Control view work in all of them and every
  git write fails (the hub bar's commit is the way to write).

**Unlock and lock** (`POST .../editor/worktrees/:worktreeId/unlock` and `/lock`) bind an agent's
worktree read-write or read-only again by restarting the editor with the changed bind (a restart
ends its terminals and VS Code's extension host; its tabs and unsaved buffers are the browser's and
stay, below). The lock state is the hub's, in memory, held with the running editor: any stop, idle
stop, failed editor opened again and hub restart leaves every agent worktree locked (fail-safe). An
owner worktree is never locked (409), a worktree that is not a root of the editor is 404, and so is
another user's editor. Unlocking while the agent still writes puts both on one folder: the owner
chooses that.

**A worktree made after the launch** (owner or agent) is listed with `attached: false`, and has
access it will get once attached, until `POST .../editor/attach` restarts the editor with every
live worktree bound. Nothing restarts by itself. **A worktree removed** drops out of the editor's
roots and out of the workspace file at once, with no restart: the editor follows the file live, and
a read-write root is first taken out by a restart (Lifecycle, below), and the folder a read-only
root's sandbox still holds goes with the removal (a mount of a folder removed on the host is
detached from the other namespaces).

**The workspace file** is at one path for the project
(`EDITOR_DATA_ROOT/<projectId>/workspace/project.code-workspace`), the same at every launch, because
that path is the workspace's identity to VS Code: its tabs, scroll positions and unsaved buffers are
kept in the browser under it, and survive a restart of the editor only while the path stays. The hub
is the only writer (`workspace.ts`): it rewrites the file in place, truncating and writing, never by
a rename, so one inode serves every launch, and the folder is bound read-only into the sandbox so
the editor cannot change which roots it holds.

## Lifecycle

`editors.ts` keeps the running editors in process memory, at most one per project:

- **starting**: an open registered it and its launch runs in the background; the url is known, the
  proxy does not route to it yet. The launch is ready once the server answers its own page over the
  socket, within 60 seconds.
- **ready**: the proxy routes to it.
- **failed**: the launch failed, or the server stopped on its own; kept with its reason until the
  next open, which starts a fresh one (every agent worktree locked).
- **stopped**: final, pushed once, then forgotten.

Open, stop, attach, unlock, lock and the hub's own stops run under the project's lock, so two never
interleave. A restart (attach, unlock, lock) stops the running editor and waits for its process to
end, then starts a new one under a new launch id on the same origin; the owner is pushed the new
`starting` row, never a `stopped` one in between.

Idle stop reuses the services' keeper (`services/keeper.ts`) as it is: each proxied websocket holds
a lease from its upgrade to its close, and when a ready editor has none the idle timer runs,
`EDITOR_IDLE_MINUTES` (30 by default). It runs from the moment the editor is ready, so one nobody
opens stops too.

A worktree's removal (`worktrees/lifecycle.ts removeWorktree`) never stops the editor, and treats
the two kinds of root differently. A **read-only** root cannot be saved into, so it drops out of the
workspace live with no restart. A **read-write** root (the owner's, or an unlocked agent's) is taken
out first: once the removal has judged what the worktree holds and held it, `detachRoot` restarts the
editor without that root and waits for the old process to end, and the worktree is judged a second
time before anything is deleted. So no save from the editor can land between that judgement and the
delete, and a file saved while the first judgement ran refuses the removal like any unsaved work
(the owner is asked again, with a new token). A refused removal leaves the root listed with
`attached: false`, for an attach. A restart that fails leaves the editor stopped, which closes the
same window; a project whose only root is removed has its editor stopped. The restart ends the
editor's terminals. Anything else writing into the folder (an agent in an unlocked worktree) is
outside this. A project's delete removes its worktrees that way, then stops its editor and removes
its extensions and workspace folders.

On SIGINT or SIGTERM the hub stops every editor. A hub that dies any other way takes its editors
with it (`--die-with-parent`), and its next start removes their leftover scratch (sockets, HOME,
`/tmp`) before it takes a request (`sweepEditorScratch`).

## API

`shared/validation/Editor.ts` has the routes and the `EditorView` shape; every route is the owner's,
and another user's project or editor answers 404. `EditorView` is `{ projectId, state:
'starting' | 'ready' | 'failed' | 'stopped', url, reason, roots: [{ worktreeId, branch,
ownerWorktree, access: 'rw' | 'ro', attached }] }` (`url` is null unless starting or ready).

| route                                                           | what                                                                                            |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `POST /api/v1/projects/:id/editor`                              | opens, idempotent: 202 starting, 200 already starting or ready; 409 with no live worktree       |
| `GET /api/v1/projects/:id/editor`                               | the view as it is; 404 with none                                                                |
| `DELETE /api/v1/projects/:id/editor`                            | stops it, answers the stopped view; 404 with none                                               |
| `POST /api/v1/projects/:id/editor/ticket`                       | the frame's sign-in ticket: 201 `{ url }`, 404 with no editor, 409 while not ready              |
| `POST /api/v1/projects/:id/editor/attach`                       | restarts with every live worktree attached; 200 with no restart when all are                    |
| `POST /api/v1/projects/:id/editor/worktrees/:worktreeId/unlock` | an agent worktree read-write, by a restart (202); 200 when it is so already; 409 for an owner's |
| `POST /api/v1/projects/:id/editor/worktrees/:worktreeId/lock`   | read-only again, by a restart; 200 when it is so already                                        |

Attach, unlock and lock need a starting or ready editor (409 otherwise) and answer 404 for a worktree
that is not one of its roots. Every later change of state arrives as a `rowUpdated` of kind `editor`
on the owner's socket, keyed by the project; a worktree made or removed pushes the row with its new
`roots`. A worktree is named by its row's id, as `GET /api/v1/worktrees` lists it. The commit,
discard, push and pull-request routes below stay on the owner's worktree, by its id.

`POST /api/v1/projects/:id/worktrees { base? }` makes a worktree of the owner's (201, its
`WorktreeView`); `DELETE /api/v1/worktrees/:id` removes one of either kind.

The hub bar's git is six routes on the worktree (`shared/validation/Worktree.ts` has them and
their shapes), each the owner's own live worktree only, run under the project's git lock beside the
agents' git tools (`worktrees/ownerChanges.ts`):

- `GET /api/v1/worktrees/:id/changes` lists every path changed against HEAD, untracked files
  included and ignored ones not, each with its status (M, A, D, T, U untracked, C conflicted) and
  lines added and removed, plus a `token` naming exactly that state of the files.
- `POST /api/v1/worktrees/:id/commit { message, paths }` commits every change as the owner (their
  name and address from the users row). `paths` is the list the owner saw and must be exactly what
  is changed now, else 409: git commits the whole index, so a commit of fewer files would carry ones
  the owner never saw (an agent's staged file). It never pushes.
- `POST /api/v1/worktrees/:id/discard { token }` restores the tracked paths from HEAD and deletes
  the untracked ones by name, only while the files are still what the token names, else 409 and
  nothing is touched: the worktree's agent may still be writing. The git runs in the sandbox
  (`claude/confine.ts confinedGit`) with only the worktree and its own metadata writable, so a
  folder an agent swaps for a symlink mid-discard steers it at nothing outside them.

Both writes refuse during a merge and while the worktree is removed or being removed, and answer
the worktree's changes as they are afterwards.

The other three publish what the owner committed (`worktrees/ownerPublish.ts`; their shapes and
refusals are in `shared/validation/Worktree.ts`). Each is for the owner's own worktree of kind `owner`
only: another user's or a missing one answers 404, an agent's 409 (agents push their own). No approval
waits, since the owner is the approver.

- `GET /api/v1/worktrees/:id/publish` answers `WorktreePublishView`: `unpushed` (commits on neither
  GitHub's copy of the branch nor its base), `onGithub` (GitHub's copy is at HEAD), `latestSubject`
  (the title prefill), `pullRequest` (`{ number, url }` the hub recorded, or null), and `github`
  (false in a project with no GitHub repository, where the group is hidden). It reads the hub's
  repository only, never GitHub.
- `POST /api/v1/worktrees/:id/push` pushes HEAD to the branch of the same name with the stored GitHub
  token (`repoGit.push`), never forced. 409 for no GitHub repository, no token, the default or a
  protected branch, no commit, a default branch not on GitHub yet, and GitHub refusing a
  non-fast-forward (the error says the branch there has commits this one lacks and that nothing was
  pushed). Answers `{ outcome: 'pushed' | 'upToDate', sha, publish }`.
- `POST /api/v1/worktrees/:id/pull-request { title, base?, body?, draft? }` opens a pull request from
  the branch (which must be on GitHub at its latest commit) into `base` (default: the worktree's base
  branch). 201 with `{ number, url, alreadyOpen: false, publish }`; when the branch has an open pull
  request already, 200 with that one and `alreadyOpen: true`.

## The tab

The tab still shows one worktree at a time (its picker, hub bar and changes); the roots, their
access and the attach, unlock and lock routes (above) are the server's, and the tab's layout for
them is a later change. The project's editor is the same whichever worktree the picker names.

The Editor section is `client/src/features/editor/ProjectEditor.tsx`, the last of the project's
sections (`/projects/:id/editor`, `features/projects/ProjectsPage.tsx`). What it reads:

- the project's worktrees from `GET /api/v1/worktrees` (`logic/worktrees.ts`): the owner's own
  first, as "yours · <branch>", newest first; then the agents', each named after its session's
  agent and read as running (a run of its session is open, `state` running or waiting), waiting
  (asking, or a back brief waiting) or finished, from `GET /api/v1/sessions?ids=…`, running ones first.
  The rows wait for the sessions and agents to load; the section opens the one picked on this
  visit, else the first, which is the owner's own when there is one. A running agent's worktree
  shows the amber band; nothing locks it.
- the owner's own worktree's standing against GitHub (`GET /api/v1/worktrees/:id/publish`), read
  on load and after a reconnect, then from the hub's `worktreePublish` pushes (a commit, a push, a
  pull request recorded, GitHub's copy of the branch or its base moving) and from a push's or an Open
  PR's answer; nothing polls. It drives the hub bar's git group (`components/PublishControls.tsx`, states in
  `logic/publish.ts`): "N commits not on GitHub" with Push, then "On GitHub · no pull request" with
  Open PR…, then the pull request's link. Push is the bar's one solid button once nothing is left to
  commit. A refused push shows the hub's words in a strip under the bar. Open PR… is a dialog (title
  from the latest commit, Into the worktree's base or the default branch, description). The group is
  hidden on an agent's worktree and where the project has no GitHub repository.
- the open worktree's changes, read once and again whenever the live work feed's row for the
  worktree (`worktreeLive`, its `updatedAt`) says its files changed, so nothing polls; the Editor tab's amber count is that worktree's uncommitted files, on every section,
  so after a reload it counts the owner's own worktree when there is one.
- the project's editor through the open route, which is idempotent, so the open is the section's
  read: while the section shows, an editor with no row, or a stopped one, is opened; a failed one
  waits for Try again. An open's `starting` answer that arrives after the launch's ready or failed
  push is dropped (`api/cache.ts openAnswer`).

The frame loads the editor's `url` with a fresh sign-in ticket (above), asked once per launch while
the frame is mounted and never on a re-read, with `sandbox="allow-scripts allow-same-origin allow-forms
allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"`, `allow="clipboard-read;
clipboard-write"` and no referrer; with no top navigation, code in the editor cannot move the hub's
page. Once shown, the section stays mounted while another section shows, so switching back finds
VS Code as it was; another project unmounts it and its editor runs on until the idle stop.

Close editor with no uncommitted files stops the editor and goes to Overview. With some, it asks:
Commit… (the commit dialog, then the stop), Keep for later (back to Overview, the editor left
running and the files counted on the tab until they are committed or discarded), or Discard…, whose
second ask warns, over a running agent's worktree, that some files may be its work in progress.
Leaving by another tab stops nothing.

The editor's pushes ride the library socket the Projects page holds (`library/api/cache.ts
applyRowUpdated`); its keys sit under the library's prefix, so the socket's re-read after a gap
re-reads them.

## The owner's own worktrees

A worktree row of kind `owner` (migration 86) is the owner's: it has no session, ever. The picker's
"New worktree from <base>", "New worktree from the default branch" (a row of its own, shown beside the first
row's unless that base is the project's default branch, which the worktree views name in
`defaultBranch`: the one row then makes it) and a row with a field for a typed base branch (Enter or its Create
button; an empty field makes nothing), or, in a project with no worktree, the section's "New
worktree from the default branch", call `POST /api/v1/projects/:id/worktrees`, which makes it the way an agent's is
made (`worktrees/lifecycle.ts createOwnerWorktree`, under the project's lock, after a fetch) as a new
branch at the base's tip: the base the picker names (the first row's), or the project's default
branch. The default branch sends no `base`; the others send it, and the hub's validation of it
answers a malformed name, a base missing on GitHub (409) or, in a project with no GitHub
repository, any base but its default as an error naming the branch, which the Editor shows and
makes nothing else. The hub names the branch after the owner's first name and the project
(`patrick-shop-front`), adding `-2`, `-3` and on while that name is taken by a local branch, a branch
on GitHub, or a live worktree. The section then opens it.

- **Nothing judges it by a session.** The reconcile pass never removes it as merged, as deleted on
  GitHub or as abandoned, at the hub's start or after; it only finishes a removal of it that a crash
  cut short, or closes one whose folder went with nothing in it, as for any worktree.
- **Only the owner removes it**, from the picker's "Remove this worktree…" (shown on one of the
  owner's) or a project's delete, through the same removal as an agent's
  (`DELETE /api/v1/worktrees/:id`): the project's editor, if open, restarts without its root
  (and keeps running), and a worktree holding uncommitted changes or commits kept nowhere else is refused with what it holds (`lost`) and a token, which the
  second ask sends back.
- **Only the owner pushes it.** Commit… commits on its branch as for any worktree; in a project on
  GitHub a commit counts as unsaved until GitHub has it, so removing it asks. The owner pushes it and
  opens its pull request from the hub bar (the publish routes above). Merging it is not built.
- **No agent reaches it.** An agent's tools find a worktree by their own session, which an owner
  worktree never has; a git request naming one is refused (`worktrees/gated.ts`); and an agent's
  `worktree_create` or dispatch on the branch an owner worktree has checked out is refused. Its
  commits live in the project's hub repository, which every agent's sandbox mounts read-only, so an
  agent can read them by branch name, as it can every other branch.

## Configuration

| variable               | default                                                      | what                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EDITOR_PUBLIC_ORIGIN` | compose: `http://editor.localhost:${EDITOR_HOST_PORT:-3300}` | the base of every editor's origin, the proxy as the browser reaches it; each project's editor is `p<id>.` in front of its host; must be a host name, not an IP; unset, no editor opens |
| `EDITOR_DOMAIN`        | unset                                                        | compose: when set, the base is `https://EDITOR_DOMAIN`, through Caddy on the home network (docs/lan.md)                                                                                |
| `EDITOR_PORT`          | 3300                                                         | the proxy's port inside the container                                                                                                                                                  |
| `EDITOR_HOST_PORT`     | 3300                                                         | the published loopback port (compose), for side-by-side stacks                                                                                                                         |
| `EDITOR_IDLE_MINUTES`  | 30                                                           | minutes with no window before an editor stops                                                                                                                                          |
| `EDITOR_DATA_ROOT`     | `/editor-data` (the `editor_data` volume)                    | per-project extensions, workspace file and presence file; the built presence extension                                                                                                 |
| `EDITOR_SCRATCH_ROOT`  | `<tmpdir>/hub-editors`                                       | per-launch scratch (HOME, /tmp, socket, user-data), swept at start                                                                                                                     |
| `OPENVSCODE_ROOT`      | `/opt/openvscode-server`                                     | the server's install                                                                                                                                                                   |

## The image

The Dockerfile downloads the openvscode-server release tarball (Linux x64), checks it against the
pinned sha256, and unpacks it into `/opt/openvscode-server`, owned by root. The release publishes no
checksum file; the pin is the asset digest GitHub's releases API lists. To move to a new release,
change `OPENVSCODE_VERSION` and `OPENVSCODE_SHA256` together, with the digest read from
`https://api.github.com/repos/gitpod-io/openvscode-server/releases`. It also makes the empty
`extensions/hub-presence` folder the hub binds its presence extension onto (above).

## Not proven

What no run has shown yet is in `.claude/plans/parked.md` under the entries that start "Editor", and
this, for the one-editor-per-project design (predicted from the multi-root spike and from reading the
code, not run: no hub sandbox can run bubblewrap, and no CI job runs it). `scripts/editor-multiroot-proof.ts`
(its header has the commands for a throwaway stack of its own beside the running hub) runs these through the real launch with two worktrees, one read-only;
the registry's access decisions are covered by `server/modules/editor/editors-roots.test.ts`, and
the real-sandbox `server/test/editor.test.ts` asserts EROFS and the unlock where bubblewrap runs.

- a write to a read-only root fails with EROFS from the editor's terminal as well as its process;
- git status and the Source Control view work in every root with the read-only repository;
- the time to ready on a restart for an unlock, lock or attach;
- removing a worktree's folder from the host while it is bound in the running editor succeeds and the
  editor stays up;
- VS Code following the workspace file's in-place rewrite when a root is dropped, and its tabs and
  unsaved buffers surviving a relaunch on the same origin and workspace path (the spike showed it
  natively, not through this hub);
- the removal of a read-write root: the restart finishing before the second judgement, in a real
  sandbox (the registry's part is tested with a stand-in launch).
