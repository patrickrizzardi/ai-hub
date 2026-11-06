# Spike: where the Editor's VS Code server runs, and how the hub reaches it

<!-- cspell:words openvscode bwrap netns eclipsecontent tsserver typings pty vsix tkn vscode Pinned -->

For Patrick and the engineer building the Editor tab (`docs/design/ui-standards.md`, "## Editor").
Every claim below comes from a run on 2026-11-06 in this worktree's stack
(`project-editor-bbe2cf67`): the `server` service's image (`oven/bun:1.4.4`, Debian 13, bubblewrap
from the image) through `docker compose run`, with this worktree mounted at `/app` (checked in
`docker compose config`), and the `services-host` daemon booted as compose defines it. Where a
claim is from reading code and not from a run, it says so.

## Verdict

Run the editor under placement A: openvscode-server inside the agent's bubblewrap recipe, on a
unix socket in a directory bound into the sandbox, reached by a small byte-pipe proxy in the hub
that listens on an origin of its own. A ran end to end in a real browser through that proxy: the
workbench, the explorer, git status, the TypeScript server, the integrated terminal with the
launch's environment (where a project's secrets go), the image's Bun and the egress proxy, and
extension installs from Open VSX through that proxy. Placement B (a container on the services daemon) serves its UI, but it cannot see the
project's worktree at all, has no network out (Open VSX fails at DNS), and has no toolchain, so it
fails the feature on three counts. YinzerFlow cannot be the proxy: it corrupts binary bodies.

Three things the build must do that are not optional, each shown by a run below: serve the editor
from an origin that is not the hub's, connect to the editor's socket in a way a symlink cannot
redirect, and decide how the editor's git writes reach the worktree's repository, which the agent
recipe mounts read-only.

## What was run

openvscode-server v1.109.5 (`openvscode-server-v1.109.5-linux-x64.tar.gz`, the latest GitHub
release, published 2026-02-20), downloaded into an empty scratch directory and checked against
the asset digest the GitHub releases API publishes
(`sha256:b433bf4f0227321a7014d8460d10a8f958adc0f45aa79bd889e84e65e8f88363`, `sha256sum -c`: OK).
The release ships no separate checksum file; the API digest over TLS is the only published one.
Unpacked it is 241 MB and carries its own Node (`node`, 123 MB) and `node-pty`. Its
`product.json` points the gallery at Open VSX (`https://open-vsx.org/vscode/gallery`). Nothing in
the downloaded content read as an instruction to an agent.

For B, the `gitpod/openvscode-server:latest` image, pulled by the services daemon. Its newest tag
on Docker Hub was last updated 2025-10-28 and runs 1.105.1; there is no `1.109.5` tag (the pull
of `gitpod/openvscode-server:1.109.5` answered "not found").

The scratch code (deleted after the spike): `launch-a.ts` starts the server with
`sandboxArgs` and `openEgress` imported from `server/modules/sandbox/` (the functions
`confinedSpawn` uses), with one service route (5432 to `services-host:5432`) and a stand-in
project secret in the environment; `proxy.ts` runs two proxies against one upstream, YinzerFlow
0.11 on :4100 with a global auth hook shaped like `requireUser`, and a `node:http` server in Bun
on :4200 that pipes bytes for bodies and upgrades; `client.ts` fetches the page, a 13 MB script and
a PNG, and opens the editor's websocket and runs the first exchange of VS Code's remote protocol
(a binary control frame `{type:'auth'}`, answered by a binary `{type:'sign'}`); `browser.ts` drives
Chromium 156 (installed into a throwaway root container; the hub image has no browser) with
playwright-core through the :4200 proxy.

Login is a stub (`resolveUser` reads no header). The spike's proxies take the cookie
`hub_session=good` as signed in and anything else as not; that function is the stand-in for
`resolveUser` once it reads a session cookie.

## 1. Does openvscode-server start and serve under each placement?

**A: yes.** Under the exact agent recipe (`--unshare-all`, own user namespace with
`--disable-userns`, `--cap-drop ALL`, own netns with loopback only, `/usr` and `/etc` read-only,
per-launch HOME and /tmp, root remounted read-only, the relay as first process), with the project
directory read-write, the server binary directory bound read-only and one extra read-write
directory for its socket:

```
<ovs>/node <ovs>/out/server-main.js --socket-path <sockdir>/ovs.sock --without-connection-token \
  --server-base-path /projects/1/editor --telemetry-level off --default-folder <project>
```

It logs `Server bound to /tmp/esock/ovs.sock` and `GET /projects/1/editor/` over the socket
answers 200 with the workbench page, every asset under `/projects/1/editor/stable-<commit>/`. One
startup error is harmless: `Unable to retrieve mac address` (the netns has no NIC; it is for the
machine id). No sandbox setting changed. Idle with no client: the server is 84 MB resident plus
25 MB for the relay; with a browser attached and a TypeScript file open, the extension host is
127 MB, the pty host 82 MB, the file watcher 61 MB and two tsserver processes 149 MB and 161 MB.

What A needs in the hub image: the release tarball unpacked somewhere the hub can bind read-only
(baked into the image, or downloaded, verified and unpacked into a read-only folder per version
the way the toolchains module already does for `/toolchains`, which is a read, not a run), and the
flags above. No new package: the server's own Node runs on the image's glibc.

**B: yes, for the UI only.** Created through the daemon API the way `daemon.ts createContainer`
publishes a service (`PortBindings` with no `HostIp`), with `--host 0.0.0.0 --port 3000
--connection-token spiketoken --server-base-path /projects/1/editor`, it logs
`Server bound to 0.0.0.0:3000` and answers from the hub at `services-host:20999` (403 without the
token, 302 to set its cookie with it). What B needs: an image the hub does not have today. The
public image is a year behind the release, and the services registry only accepts each service's
official repository, so B means the hub building and shipping its own editor image into the
services daemon, which it has no path for.

## 2. How does the hub reach it?

**A: through a unix socket in a directory bound read-write into the sandbox at its own path.**
The hub connects to `<sockdir>/ovs.sock` from its own namespace; the editor needs no network
listener and none of the sandbox's network changes. The relay only carries sandbox-to-hub
traffic, and it is not needed for this direction.

**The socket path can be redirected by the editor. Shown by a run.** The directory is writable
from inside the sandbox, so code in the editor (a terminal command, an extension, a task) can
replace `ovs.sock` with a symlink. A second sandbox with the same binds ran
`mv ovs.sock real.sock && ln -s /services-sock/docker.sock ovs.sock`; the hub's next connect to
`ovs.sock` then reached the services daemon (`/_ping` answered `OK`, `/version` answered
`Docker Engine - Community 29.9.3`). Through the proxy, the editor's own page could then drive the
daemon API, which is every project's services and their data; another editor's socket path is
reachable the same way, which is another project. The fix, also run: open the path with
`O_PATH | O_NOFOLLOW`, refuse unless `fstat` says it is a socket, and connect to
`/proc/self/fd/<fd>`. The planted symlink was refused (`not a socket (symlink=true)`) and the real
socket answered 200 through its pinned descriptor. A check of the path followed by a connect to
the path is not a fix, since the editor can swap the file between the two.

**B: through the daemon's published port, `services-host:<port>`, on the services network**, as
the services doc describes. Anything else on that network reaches the port too, so B needs the
connection token. The token check is in band: with a wrong token in the protocol's first message
the server answered `{"type":"error","reason":"Unauthorized client refused: auth mismatch"}`, and
the served page does not carry the token, so the browser's workbench has to hold it in its
`vscode-tkn` cookie. That the workbench reads it from that cookie is from VS Code's source, not
from a run.

## 3. Can the hub's HTTP server proxy it behind the login?

**YinzerFlow 0.11 cannot.** Run against the editor under A:

- `/projects/:id/editor/*` registers but matches nothing (404 for the page and every asset), and
  `:rest` matches one segment only. Only the not-found handler (`onNotFound`) reaches every path,
  which makes the hub's 404 handler its editor proxy.
- Through `onNotFound` the 13 MB script arrived intact, but the 2,721-byte PNG arrived as 3,628
  bytes with a different hash: a `Buffer` returned from a handler is sent base64-encoded. Fonts,
  images and vsix downloads would all be corrupt.
- A handler returns a whole body, so every response is buffered in the hub before it is sent; no
  streaming.
- Websockets: `app.ws('/projects/:id/editor')` does match the editor's socket path and the
  relay copied binary frames both ways (the protocol's sign request came back), but the hub must
  terminate each socket and open a second one upstream, and the library closes a connection that
  falls 1 MiB behind, caps connections at 50 per IP and counts every upgrade in the 300-a-minute
  rate limiter that every asset request also counts against.

**The smallest correct alternative is a second listener in the hub that pipes bytes.** The
`node:http` server in Bun on :4200 (about 60 lines) passed every check, against A over the unix
socket and against B over TCP:

| check                                | result                                                                                                                                                                 |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP without the hub cookie          | 401                                                                                                                                                                    |
| HTTP with it, the page               | 200, CSP gains `frame-ancestors http://localhost:5173`                                                                                                                 |
| 13,109,584-byte script               | byte-identical to a direct fetch (sha256 prefix `a6a2e31f8d3a644f` both ways)                                                                                          |
| 2,721-byte PNG                       | byte-identical (`a51653af6534e063` both ways)                                                                                                                          |
| websocket upgrade without the cookie | refused, 401, no 101                                                                                                                                                   |
| websocket upgrade with it            | 101, then the binary `auth` frame out and the binary `sign` frame back                                                                                                 |
| the hub cookie and `Authorization`   | stripped: an echo upstream received `vscode-tkn=t; other=1` and no `authorization` from a request that sent `hub_session=good; vscode-tkn=t; other=1` and `Bearer hub` |

In Chromium, through this proxy, the editor under A loaded in about 4 seconds, listed the project's
files, showed the branch (`master*`) and git changes, and exchanged 295 binary websocket frames out
and 407 in. Opening `a.ts`, which holds a planted type error, started two tsserver processes and
the typings installer, and the status bar counted 1 error. Without the cookie the same page
answered 401. Of the page's requests, 24 answered 200, 2 answered 404 and one ended
`ERR_BLOCKED_BY_RESPONSE` (which files was not looked into); none stopped the workbench. A later step
of the scripted run (a click after the extension install) timed out on an overlay; the terminal
had already been proven in the run before it.

The spike ran the listener as its own process; in the hub it would be one more listener in the
same process, which was not run. It upgrades on any path; the build checks the path names a
project the user may open before it pipes.

**Same origin as the hub is not safe, whatever proxies it.** The editor serves the project's files
from its own origin: `vscode-remote-resource?path=<project>/evil.html` answered 200 with
`Content-Type: text/html` and the file's `<script>` as written, with no CSP. The workbench's own
CSP allows `'unsafe-eval'` and `connect-src 'self'`, and web extensions run in a worker on the
page's origin (from VS Code's design, not run). Served under the hub's origin, any project file or
extension would run as the hub's page and call the hub's API with the owner's cookie: start
agents, read rows, use the GitHub and Claude tokens through the tools. So the editor is served from
an origin of its own (its own port or host name), with a cookie of its own scoped to that origin,
and the hub's client frames it from `/projects/:id/editor`. The proxy adds `frame-ancestors` with
the hub client's origin (run) and checks the websocket `Origin` against the editor origin (not in
the spike's proxy; it is in the list below).

The workbench also asks the browser to load webview content (Markdown preview, extension webviews)
from `https://<uuid>.vscode-cdn.net/...` (`product.json` `webviewContentExternalBaseUrlTemplate`);
Chromium requested it during the run. That is a third party seeing the editor's webviews, and it
fails offline. The build either accepts it or serves the webview files itself from another origin
and points that setting there.

## 4. Extensions from Open VSX

**A: yes, through the egress proxy, with no policy change.** `server-main.js --install-extension
esbenp.prettier-vscode --install-extension oxc.oxc-vscode` inside the sandbox installed
Prettier 12.4.0 and oxc 1.64.1. The egress proxy resolved only `open-vsx.org` and
`openvsx.eclipsecontent.org`, both on 443. From the Extensions view in Chromium, an install
(vscode-icons, after VS Code's first-install "Do you trust the publisher" dialog) succeeded the
same way: the server fetched it through the egress proxy from the same two hosts. The browser
also talks to both hosts itself: the workbench queries the gallery from the page, so the owner's
browser reaches Open VSX directly, whatever the sandbox's egress says.

Installed extensions land in `~/.openvscode-server/extensions`, which is in the per-launch HOME,
so they are gone at the next launch. The build gives `--extensions-dir` (and `--server-data-dir`)
a persistent folder bound read-write. It must be per project: a folder shared by two projects lets
code in one write an extension that then runs in the other.

**B: no.** From the editor container `curl https://open-vsx.org/`, `https://example.com/` and
`http://server:3200/` all failed with `Resolving timed out`, and `--install-extension` failed with
`getaddrinfo EAI_AGAIN open-vsx.org`. The services daemon drops every new connection from its
container bridges (`services-host/namespace-start.sh`, mangle PREROUTING), and the services doc
says service containers must not open new connections. Making B install extensions means
weakening that rule for the editor's containers, which would give the editor (arbitrary code)
an open path out of the daemon that also holds every project's databases.

## 5. Terminal, toolchains, services, and the worktree

**A: the terminal runs and has what an agent launch has.** In Chromium the integrated terminal
opened and ran a command that wrote, inside the project, `proxy=http://127.0.0.1:3128
secret=project-secret-value bun=1.4.4`: the relay's proxy variables, the launch's environment
(where an agent's project secrets go), and the image's Bun. The same mechanism outside the browser
(`node-pty` under the editor's Node in the sandbox, running bash) also showed git on PATH,
`127.0.0.1:5432` accepting (the service route's relay listener; no service was running behind it,
so a query was not run), no `/workspaces` and no `/services-sock`, and PID 1 the bwrap'd relay.
The terminal's shell is the user's login shell, `/bin/sh` here, so the bash `/dev/tcp` probe read
`closed` in the browser; the build sets `terminal.integrated.defaultProfile.linux` to bash.
Toolchains were not mounted in this spike; `launchLayout` would add them exactly as for an agent,
since the editor is one more bwrap launch.

**A: git can read but cannot write under the agent recipe.** With a hub-shaped repository
(`/worktrees/.repos/spike.git`, bare) bound read-only and its worktree read-write, as
`confinedSpawn` binds them, `git status` worked and `git add` failed with
`Unable to create '/worktrees/.repos/spike.git/worktrees/wt/index.lock': Read-only file system`.
A worktree's index and HEAD live in the repository, so staging fails as well as committing. VS
Code's Source Control (stage, commit, discard) needs that changed. The options, a decision for
Patrick: bind the repository read-write for editor launches, which lets editor code rewrite every
branch of the project's repository (the agents' included), its config and its hooks; or keep it
read-only and route stage and commit through the hub's git tools from the hub bar, which leaves VS
Code's own Source Control view read-only.

**B: the worktree cannot be seen at all.** The services daemon resolves bind sources in its own
container's file system: a `Mounts` bind of `/worktrees/spike/proj` was refused (`bind source path
does not exist`) and a legacy `Binds` bind failed (`mkdir /worktrees: permission denied`). The
container's terminal has no Bun and no node on PATH, no `/worktrees`, no `/toolchains` and no
proxy variables, and runs as uid 1000 of the daemon's user namespace (200999 outside), which does
not own the hub's files even if the volume were shared. Mounting the worktrees volume into
`services-host` would hand the services daemon every project's worktrees.

## 6. Recommendation

**A.** The deciding fact is that only A sees the project's worktree: the services daemon cannot
bind a path from the hub's volumes, so B cannot edit a file without giving that daemon every
project's worktrees. A also inherits, unchanged and proven here, everything the agents already
have: the toolchains, the project's environment, the egress policy that lets Open VSX through and
nothing private, and the service routes. B's useful part is the services module's lease and idle
keeper, which A can reuse as it is: `keeper.ts createKeeper` is keyed by a number and a holder
string and depends on nothing in the services rows (read). `instances.ts createLocks` is generic
too. The rest does not fit an editor: `start.ts`, `reconcile.ts` and `instances.ts` are built on
`ServiceInstance` rows, the catalog's on/off switch and allowed versions, start hooks that
provision databases, and container restarts the hub did not make; `daemon.ts createContainer`
takes one volume and one port and no bind; `registry.ts` and `imageTags.ts` look up an official
image that, for the editor, is a year stale. The state machine's states fit as a pattern; its
events (`restarted`, `adopt`) are about containers.

## What the build must handle

- **Its own origin.** The editor listener on a port or host of its own, never the hub's origin;
  compose publishes that port on loopback like the others. The hub client frames it; the proxy
  sets `frame-ancestors` to the client's origin and refuses a websocket whose `Origin` is not the
  editor's.
- **Its own sign-in.** The hub's session cookie never reaches the editor's origin or the editor
  (stripped, as run). The editor origin needs a cookie of its own, issued by the hub to the
  signed-in owner for one project, so the listener validates the same session without seeing it.
  Login itself is the parked "Auth is a stub", whose trigger names the first browser client that
  needs to sign in; the spec's "reachable only through the hub's login" cannot hold while
  `resolveUser` checks nothing.
- **A pinned socket connect**: `O_PATH | O_NOFOLLOW`, `fstat` is a socket, connect through
  `/proc/self/fd/<fd>`, on every connection.
- **A byte pipe, not YinzerFlow**, for HTTP bodies and websocket upgrades.
- **Git writes**: Patrick's decision above (repository read-write for editor launches, or stage
  and commit through the hub).
- **Persistent per-project extensions and server data**: `--extensions-dir` and
  `--server-data-dir` in a per-project folder bound read-write; never shared across projects.
- **Workspace trust**: the first open of a folder shows VS Code's modal "Do you trust the authors
  of the files in this folder?", which blocks the window until answered. Answered "No" (Restricted
  Mode), the TypeScript server still reported the planted error and an extension still installed;
  what Restricted Mode turns off (tasks, debugging, extensions that do not declare support) is VS
  Code's documented behaviour, not run. The sandbox is the trust
  boundary, so the build decides once: workspace trust off in the server's machine settings, or
  left to the owner per folder.
- **Webviews**: accept `vscode-cdn.net` or self-host the webview files on another origin.
- **One editor per worktree**: one launch per (user, worktree), binding only that worktree and its
  repository; the worktree picker switches launches, never mounts a second worktree into one.
- **Idle stop.** openvscode-server has no idle shutdown of its own (`--help` lists none), and it
  keeps a disconnected session's extension host for 3 hours by default
  (`[reconnection-grace-time] ... 10800s`). The hub counts the proxied websockets per launch and
  holds a lease while any is open (`keeper.ts` as it is), starts the idle timer when the last
  closes, and on its end sends SIGTERM to the launch, which `--die-with-parent` and the relay pass
  on. Set `--reconnection-grace-time` well under the idle timeout. A hub restart ends every editor
  (`--die-with-parent`), so the editor tab reconnects to a fresh launch.
- **Closing with uncommitted changes.** Uncommitted means two things here: files changed on disk
  but not committed, which the hub reads itself with `git status` in the worktree from outside
  the sandbox; and editor buffers not yet saved, which only the browser knows. Before the tab
  closes or the idle stop fires, the hub asks the workbench to save all (or warns that unsaved
  buffers will be lost), then runs `git status` and offers Commit, Keep for later or Discard.
  Commit and Discard go through the hub's git tools whichever git option is chosen above, so they
  work even with the repository read-only. Kept changes are the worktree's state, so they survive
  the idle stop. How the hub asks the workbench to save from outside the iframe was not run.
- **Distribution and updates**: the tarball verified against the release digest, unpacked
  read-only, one folder per version; the release cadence lags VS Code (1.109.5 is nine months old
  as of this run).

## Not run

- The editor's websocket through YinzerFlow beyond the protocol's first exchange.
- The proxy as a listener inside the hub process (run as its own Bun process).
- A database query from the editor's terminal through a service route (the route's relay port
  accepted; no service ran behind it).
- Toolchains mounted into an editor launch (they would come from `launchLayout` unchanged).
- B in a browser, B's terminal through the UI, and whether service containers on one bridge can
  reach each other.
- Saving editor buffers from outside the iframe, and how the hub bar talks to the workbench.
- Whether the workbench's request count fits the hub's rate limiter (the separate listener has
  none).

## Files left in the tree

None besides this file. The scratch code, the download and the browser install were in the
session scratchpad and were deleted; the `spike-editor` container and the
`gitpod/openvscode-server` image were removed from the services daemon.
