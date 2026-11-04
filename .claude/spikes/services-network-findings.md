# Spike: an agent sandbox with its own network, outbound only, plus a service allow-list

<!-- cspell:words libc libslirp lsns netns nftables nsenter passt pidfd setns slirp unpriv userns -->

For the conductor designing the sandbox-network change (parked: "A sandboxed agent can call the
hub's own HTTP API" and "Agent sandbox: what the confinement leaves open"). Every claim below comes
from a run on 2026-11-04 in the `services` worktree's stack (`services-bbe2cf67`) or in throwaway
`spike-net-*` containers started with the server's exact `security_opt` (seccomp.json,
apparmor=unconfined, systempaths=unconfined), user `bun`, on the compose network. Host: Ubuntu,
kernel 7.0.0-34, `kernel.apparmor_restrict_unprivileged_userns=1`. Server base image: `oven/bun:1.4.4`
(Debian 13 trixie), bubblewrap 0.12.0.

## Verdict

A user-space network helper (pasta or slirp4netns) **does not work** in this container: neither
can create its own user namespace (AppArmor denies it) nor attach to the one bwrap creates (EPERM
on `setns(CLONE_NEWNET)`). Use a different design that needs no new privilege and no new package.
Run the agent in bwrap's existing `network: 'none'` namespace, which the acceptance checks already
use, and give it one way out: unix sockets bound into the sandbox. They lead to an egress proxy in
the hub process that refuses every non-public address, plus one raw pipe per allowed service. Run
end to end, it blocks every private target on the list, the hub API included. Public HTTPS, git
and `bun install` work, the real Claude CLI reaches api.anthropic.com, and the full test suite
passes with the prototype in place (2075 pass, 0 fail).

## 1. Can bwrap give the agent a new network namespace here?

Yes. The `--share-net` flag is what keeps it on the hub's network today. Drop it, and
`--unshare-all` gives a namespace with only `lo`, which `network: 'none'` in
`server/modules/sandbox/bwrap.ts` already does for check runs:

```
$ docker exec services-bbe2cf67-server-1 sh -c 'bwrap --unshare-all --unshare-user --disable-userns \
    --die-with-parent --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib \
    --symlink usr/lib64 /lib64 --ro-bind /etc /etc --proc /proc --dev /dev -- \
    sh -c "cat /proc/net/dev; readlink /proc/self/ns/net"; readlink /proc/self/ns/net'
    lo:       0       0 ...          (only lo)
net:[4026535003]                      (sandbox)
net:[4026537188]                      (hub container)
```

This works only because the host's AppArmor ships `/etc/apparmor.d/bwrap-userns-restrict`, which
attaches to `/usr/bin/bwrap` by path and allows `userns`. Every process bwrap starts runs under
the stacked `bwrap//&unpriv_bwrap` profile, which has `audit deny capability` (seen in
`/proc/<pid>/attr/current`). The same is true of today's sandbox. It is a host dependency worth
knowing: on a host without that profile, the sandbox behaves differently.

## 2. Which helper works unprivileged? Neither

Both are in the base image's repository (Debian 13). Sizes, measured as image layers on top of
`ai-hub:latest`:

| package       | version                           | image layer      | needs                                |
| ------------- | --------------------------------- | ---------------- | ------------------------------------ |
| passt (pasta) | 0.0~git20250503.587980c-2+deb13u1 | 1.06 MB          | libc only                            |
| slirp4netns   | 1.2.1-1.1                         | 5.37 MB          | glib, libslirp                       |
| nftables      | 1.1.3-1                           | 2.7 MB           | (for the firewall option)            |
| socat         | 1.8.0.3-1+deb13u1                 | 1.8 MB installed | (optional relay, see recommendation) |

Neither helper got as far as needing `/dev/net/tun`. Both stop earlier, and the device node is not
in the container anyway (`ls /dev/net/tun`: no such file). Both use a tap device, so both would
also need `devices: [/dev/net/tun]` in compose.

- **pasta creating its own namespace** (`pasta --config-net -- cmd`): `Couldn't write to
/proc/self/uid_map: Operation not permitted`. `unshare -r` fails the same way. The host kernel
  log shows why: `apparmor="AUDIT" operation="userns_create" ... comm="pasta.avx2" ...
target="unprivileged_userns"`, then `apparmor="DENIED" operation="capable" ...
capname="sys_admin"`. Only bwrap has a profile that allows user namespaces.
- **pasta or slirp4netns attaching to bwrap's namespace** (bwrap started with `--info-fd` and
  `--block-fd`, helper pointed at the child pid): both fail on the same call. In the strace of
  pasta, `setns(5, CLONE_NEWUSER) = 0`, then the capset succeeds, then `setns(5, CLONE_NEWNET) = -1
EPERM`. slirp4netns prints `setns(CLONE_NEWNET): Operation not permitted`. `lsns -o NS,PNS,ONS`
  shows the cause: bwrap nests two user namespaces, with or without `--disable-userns`. The
  network namespace belongs to the outer one, which has no process in it, and the sandboxed
  process sits in the inner one. Entering the inner one gives no capability over the network
  namespace. `nsenter --user-parent` gets EPERM too.
- `nsenter -t <pid> --user --net --keep-caps` (one pidfd `setns`) does get into the namespace with
  full capabilities, but `ip link add` and `nft add table` still fail (`Operation not permitted
(you must be root)`). The network namespace's owner is the outer user namespace, out of reach.

Making a helper work would take host-side AppArmor changes, or a bwrap fork that does not nest.
Both are outside the image, so this spike stopped there.

## 3. Reachability from inside, measured

The probe script ran each target as a TCP connect (`/dev/tcp`, 3 s timeout) or with curl. The
compose network is 192.168.64.0/20: the gateway is .1, dragonfly .2, postgres .3, the hub
`services-bbe2cf67-server-1` .4, the stand-in hub container .7, and the allowed and forbidden
Postgres .5 and .6. The host's sshd on `0.0.0.0:22` was the real listener behind the gateway,
docker0 and LAN targets.

| target                                                         | today (`--share-net`)   | proposed (own netns + egress proxy)                                                |
| -------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| `https://api.anthropic.com` (curl)                             | 405                     | 405 (via proxy)                                                                    |
| `bun fetch` POST api.anthropic.com                             | —                       | 401 (Bun honours `HTTPS_PROXY`)                                                    |
| `git ls-remote https://github.com/oven-sh/bun HEAD`            | b9f2ec36…               | b9f2ec36…                                                                          |
| DNS inside the sandbox (`getent hosts`)                        | resolves                | **none**: the proxy resolves instead                                               |
| hub `127.0.0.1:3200` (real server container, `/api/v1/health`) | **200**                 | refused (no listener on the sandbox's lo; `NO_PROXY` keeps loopback off the proxy) |
| hub stand-in on its container's own IP `:3200`                 | OPEN                    | blocked direct, 403 via proxy                                                      |
| real hub by name and IP `:3200`                                | **200** / OPEN          | blocked direct, 403 via proxy                                                      |
| `postgres:5432`, `192.168.64.3:5432`                           | OPEN                    | blocked, 403                                                                       |
| `dragonfly:6379`, `192.168.64.2:6379`                          | OPEN                    | blocked, 403                                                                       |
| compose gateway `192.168.64.1:22`                              | OPEN                    | blocked, 403                                                                       |
| docker0 `172.17.0.1:22`                                        | OPEN                    | blocked, 403                                                                       |
| host LAN IP `10.1.4.4:22`                                      | OPEN                    | blocked, 403                                                                       |
| `169.254.169.254`                                              | no listener here        | blocked, 403 (proxy log: `not a public destination`)                               |
| 10/8, 172.16/12, 192.168/16 samples                            | no listener here        | blocked, 403                                                                       |
| `[::1]`, `[::ffff:127.0.0.1]`, `0.0.0.0`, `2130706433`         | —                       | refused or 403                                                                     |
| allowed `spike-net-pg:5432`                                    | OPEN (as is everything) | Postgres SSLRequest answered `N` via `127.0.0.1:15432`                             |
| forbidden `spike-net-pg2:5432`                                 | OPEN                    | blocked direct, CONNECT 403                                                        |

Today's column is the hole the parked entries describe, now proven by a run: the sandbox reaches
the hub API (200), both compose stores, and the host's sshd through three addresses.

The pasta flags the brief asked for (`--no-map-gw`, `--map-host-loopback none`,
`-t none -u none -T none -U none`, `--ipv4-only`) cannot be verified, because pasta never runs
here. Its defaults map the gateway address to the host's loopback, and `-T auto` would forward the
container's loopback ports, the hub's 3200 included. Anyone who revisits a helper must disable
both.

## 4. The allow-list: the mechanisms compared

- **(a) nftables inside the sandbox's namespace.** Ruled out by the runs above. The capability is
  out of reach from outside, and inside the sandbox AppArmor's `unpriv_bwrap` denies every
  capability anyway.
- **(b) pasta port mappings.** Ruled out: pasta does not run (section 2).
- **(c) a relay.** Works, and is chosen, together with an egress proxy for public traffic:
  - `egress-proxy.ts.txt` runs in the hub process, in the hub's network namespace, and listens
    only on unix sockets in the launch's scratch directory (`<scratch>/net/`):
    - `proxy.sock` is an HTTP proxy (CONNECT, plus plain-HTTP absolute-form). It resolves the name
      itself and refuses (403) unless every address is public. It connects to the exact address it
      checked, so rebinding the name gains nothing.
    - `svc-<n>.sock` is a raw pipe to one allowed `host:port`, re-resolved on each connection, so a
      service container that changes IP still works.
  - `sandbox-relay.ts.txt` is the first process inside the sandbox. It listens on the sandbox's own
    `127.0.0.1:<port>`, one port per socket, then starts the real command with `HTTPS_PROXY`,
    `HTTP_PROXY`, the lowercase forms and `NO_PROXY=localhost,127.0.0.1,::1`. It passes descriptor 3
    (the OAuth token) through untouched, forwards SIGTERM, SIGINT and SIGHUP, and exits with the
    child.
  - Unix sockets are not namespaced by network, so the read-only bind of `<scratch>/net` is the
    sandbox's only way out. The sandbox has no route at all to any private range, so nothing has
    to be filtered at the packet level.

The end-to-end run went through the real `confinedSpawn` prototype in the compose `server`
service, with the services list `[[15432, 'spike-net-pg:5432']]`:

```
=== proto
fd3 token: tok-on-fd3
proxy env: http://127.0.0.1:3128
api.anthropic.com: 405
refused GET services-bbe2cf67-server-1:3200: services-bbe2cf67-server-1 is not a public destination
hub by container name: 403
postgres direct: blocked
dragonfly direct: blocked
allowed spike-net-pg via 127.0.0.1:15432: N
forbidden spike-net-pg2 direct: blocked
1 package installed [147.00ms]
```

## 5. bun install, curl, and the existing tests

- `bun install --no-cache` of one package from the public registry took 147 ms through the proxy.
  `curl` works through the proxy without local DNS, and so does `git` over https.
- A command that ignores the proxy variables gets no network at all: no DNS, and nothing but
  loopback. That covers `dig`, `ping`, `ssh git@github.com` and raw TCP to a public database. It
  fails closed.
- Test suite: `docker compose run --rm -v <prototype>:/app/server/modules/claude/confine.ts:ro
server bun run test` gave **2075 pass, 0 fail, 124 files, 32 s**. That covers the sandbox tests
  `agent-env.test.ts`, `worktree-sandbox.test.ts`, `projects.test.ts` (confinedSpawn) and
  `check-runner.test.ts`. No current test checks what an agent can reach over the network, so a
  green suite shows only that the change breaks nothing. It does not show the network boundary.

## 6. Cost per launch, process lifetime, the hub killed mid-launch

- Median spawn-to-exit time over 20 launches of `/usr/bin/true` through `confinedSpawn`: 11.3 ms
  today, 39.4 ms with the prototype, **+28 ms**, nearly all of it the Bun relay starting.
- Processes: one more inside the sandbox (the Bun relay, 23.8 MB RSS) and none outside. The
  proxy's sockets are servers inside the hub process, closed in the spawn hook's exit cleanup.
- When the agent exits, the relay exits with it (`exit` handler), and the next process listing
  showed no live bwrap, relay or proxy.
- When the hub is killed mid-launch (the driver hit with `kill -9` while a 60 s `sleep` ran through
  the prototype), bwrap, the relay and the sleep were all gone a second later (`--die-with-parent`).
  The scratch directory stays, with two dead socket files in it. A crash leaves scratch behind
  today too.
- The zombie entry ("A zombie bwrap process is left behind by each agent turn") is now measured.
  In a container from the same image whose PID 1 is not an init, **20 launches left 20 defunct
  `bwrap`**, with today's code and with the prototype alike. The network change adds none. The
  count is that entry's trigger, so the trigger has fired. The likely fix is the one the entry
  names, `init: true`.

## 7. What this spike could not test

- **A real turn with an OAuth token.** None is in the scratch stack. Instead, the real bundled CLI
  (`claude-agent-sdk-linux-x64@0.3.312`) ran `-p "say hi"` through the prototype with a dummy
  `ANTHROPIC_API_KEY`. It printed `Invalid API key`, so the API answered through the proxy, and
  the proxy logged 13× `CONNECT api.anthropic.com:443` and 1× `CONNECT
http-intake.logs.us5.datadoghq.com:443` (telemetry). The sandbox has no other route, so
  everything the CLI did went through `HTTPS_PROXY`. In the build, read the proxy log of a real
  OAuth turn for the hosts it uses: token refresh, any Statsig or Sentry host, WebFetch and
  WebSearch targets, and MCP over HTTP. Any one that fails must show up there as a refusal, not as
  a silent hang.
- **Throughput.** All agent traffic now passes through the hub's event loop. Only a one-package
  install was measured. A large `bun install` or `git clone` inside a session needs a measurement.
- **IPv6.** The compose network has no IPv6. The proxy refuses everything but global unicast
  (2000::/3), and also refuses 6to4, Teredo and documentation addresses, but no IPv6 path was run.

## Recommendation

**Helper:** none. **Mechanism:** the agent runs in its own network namespace (`network: 'none'`)
and goes out through the hub-side egress proxy over bound unix sockets, with one raw relay per
allowed service, as in (c) above.

**Dockerfile:** no change for the chosen design, because it uses only bwrap and Bun, both already
in the image. One optional change trades memory and startup for a package: replace the Bun relay
with socat, one process per port, about 1-2 MB each instead of 24 MB, which matters at 8 running
sessions (about 190 MB of relays):

```
-  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git \
+  && apt-get install -y --no-install-recommends bubblewrap ca-certificates curl git socat \
```

Do not add passt, slirp4netns or nftables: none of them can work here (section 2).

**confine.ts:** the full prototype is `.claude/spikes/services-network/confine.proto.ts.txt`, the
file the test suite ran as `confine.ts`. The three prototype files are kept as `.ts.txt` because
`bun run validate` lints and formats `.claude/`, and spike code is not written to the project's
lint rules. Rename them to `.ts` to run them. The diff against today's file:

```
+ import { mkdirSync } from 'node:fs';
+ import { startEgress } from '<sandbox/egress.ts in the build>';
+ const RELAY = '<path of the relay script in the image>';
+ const PROXY_PORT = '3128';
  interface Confinement {
+   // services the agent may reach: [port on the sandbox's 127.0.0.1, 'host:port' the hub dials]
+   services?: ReadonlyArray<readonly [number, string]>;
  }
  ...
    const scratch = newScratch('agent-');
+   const netDir = join(scratch, 'net');
+   mkdirSync(netDir);
+   const egress = startEgress(netDir, services.map(([, target]) => target));
    const binds = [
+     { path: netDir, readOnly: true },
+     { path: RELAY, readOnly: true },
      ...
-   ...sandboxArgs({ cwd, readOnly, network: 'shared', command, home, scratch, binds }),
-   ...args,
+   ...sandboxArgs({ cwd, readOnly, network: 'none', command: process.execPath, home, scratch, binds }),
+   RELAY, netDir, PROXY_PORT, ...services.map(([port]) => String(port)), '--', command, ...args,
  ...
    const cleanup = (): void => {
+     void egress.then((e) => e.close());
      dropScratch(scratch);
```

The build should also do these:

- Move `startEgress` and the relay into `server/modules/sandbox/`. Have `sandboxArgs` take
  `network: 'egress'` with `{ dir, relay, proxyPort, servicePorts }`, so the binds and the command
  prefix live in the one recipe. Remove the `'shared'` mode, leaving no path back to the hub's
  network.
- The SDK spawn hook is synchronous, and the prototype starts listening without awaiting it.
  Unix-socket listen finishes long before bwrap and the relay are up (about 30 ms), but the relay
  should retry `ENOENT` and `ECONNREFUSED` briefly so that ordering never depends on timing.
- Add `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `ALL_PROXY` and their lowercase forms to the
  reserved environment names (`shared/validation/Secret.ts`), so a project secret cannot set them
  unseen. The relay overrides them anyway, and overriding them only cuts the agent's own network.
- Add one High-tier test through the real sandbox, like `agent-env.test.ts`: from inside, the hub's
  port and a compose service are refused, and an allowed service answers. Nothing tests this
  boundary today.
- Pick the proxy port and the service ports so they do not collide with an agent's own dev
  servers, for example the service's native port (5432, 3306, 6379) when there is one instance,
  and a hub-assigned range such as 15400-15499 beyond that.

**What remains open after this change:**

1. The agent can still reach any public host, so a project secret or the token can still leave
   over HTTPS, as today. Closing that needs a domain allow-list in the proxy, which the design
   makes a one-function change.
2. "Public" is decided by address. A service on a public IP of the host itself would be reachable.
   Today the hub's port is published on 127.0.0.1 only and the host's address is private
   (10.1.4.4), so no such path exists. Publishing the hub beyond loopback, already a trigger in
   the auth-stub entry, would reopen it.
3. Tools that ignore proxy variables and need DNS or raw TCP to the internet stop working,
   including `ssh` remotes. A SOCKS listener on the same proxy socket would restore most of them,
   if the build wants that.
4. The confinement depends on the host's `bwrap` AppArmor profile (section 1). That is unchanged
   by this design, and this design adds no new host dependency.
5. The hub API stays fully blocked from the sandbox: there is no residual hole to it in this
   design. The agent reaches the hub only through its MCP server over stdio, as today.

**For the daemon spike's services:** the sandbox never needs a service's real address. It
connects to a fixed `127.0.0.1:<port>` that the hub chooses. The only requirement is that the
**hub process** can reach each service's `host:port` from its own network namespace, by a name or
address that the hub re-resolves on each connection. Restarts that change a container's IP are
then harmless. The service's address has to be stable, or able to be looked up, only from the
hub's side. The port range on the hub side is free to choose. The ports inside the sandbox are
set per launch.
