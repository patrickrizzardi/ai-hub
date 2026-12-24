# The hub on the home network

<!-- cspell:words Cloudflare Ubiquiti -->

Reader: the owner opening the hub from a laptop on the home network, and the engineer who changes
how the hub is reached.

The hub, its editors, the client dev server, Postgres and Dragonfly are published on this machine's
loopback only. One compose service, `caddy`, is published on the LAN: port 443 on `LAN_BIND_IP`
(10.1.4.4 here). It serves https on two names:

- `hub.redact.digital` (`HUB_DOMAIN`): the hub client, built into `client/dist` by the
  `client-build` service, `/api` (REST and websockets) forwarded to the hub, and `/api/v1/media`
  (chat image bytes) forwarded to the hub's media listener;
- `*.edit.redact.digital` (`EDITOR_DOMAIN`): every editor, forwarded to the editor proxy. A
  wildcard, because each project's editor is its own origin, `p<projectId>.edit.redact.digital`
  (docs/editor.md, "How the browser reaches it"); the bare `edit.redact.digital` is never used.

Its certificate is a real Let's Encrypt one, for `hub.redact.digital` and `*.edit.redact.digital`.
Caddy proves the names with the DNS-01 challenge, writing a TXT record through Cloudflare's API, so
nothing on the internet connects to this machine directly and port 80 stays closed. The one thing
that reaches the hub from the internet is the owner's own visit and GitHub's webhook deliveries,
both through the Cloudflare tunnel (below). The image is Caddy
built with the `caddy-dns/cloudflare` module (`docker/caddy/Dockerfile`), and the configuration is
`docker/caddy/Caddyfile`.

Everything is off until asked for. `caddy` and `client-build` run only with the `lan` compose
profile, so a plain `docker compose up`, a worktree's stack and the tests never start them, and
`LAN_BIND_IP` defaults to 127.0.0.1, so even with the profile on, a fresh clone exposes nothing.

## Setting it up

1. **A Cloudflare API token.** In Cloudflare, My Profile › API Tokens › Create Token, from the
   "Edit zone DNS" template: permission Zone › DNS › Edit, zone resources Include › Specific zone ›
   `redact.digital`, nothing else. Save it in a file outside the repository that you and your own
   group can read, and nobody else:

   ```sh
   mkdir -p ~/.config/ai-hub
   install -m 640 /dev/null ~/.config/ai-hub/cloudflare-api-token
   # paste the token into that file with an editor, so it stays out of your shell history
   stat -c %g ~/.config/ai-hub/cloudflare-api-token
   ```

   That path is the default; `CLOUDFLARE_API_TOKEN_FILE` in `.env` names another. Only the `caddy`
   container sees the file, at `/run/secrets/cloudflare_api_token`. Caddy runs with no capability,
   so it reads the file as a member of its group: `CLOUDFLARE_TOKEN_GID` in `.env` is the number
   `stat` printed, 1000 when unset. That group should hold no one but you; with a file of mode 600,
   or a group that is not the file's, Caddy cannot read the token and gets no certificate. The token is never in an
   environment variable, where `docker inspect` and `docker compose config` would print it, and
   never in `.env`, which every worktree copies and the server container mounts.

2. **Two DNS records** in Cloudflare's `redact.digital` zone, both DNS only (grey cloud), not
   proxied:

   | type | name     | content  |
   | ---- | -------- | -------- |
   | A    | `hub`    | 10.1.4.4 |
   | A    | `*.edit` | 10.1.4.4 |

   A private address in public DNS is harmless: the names lead somewhere only from inside this
   network, and all they tell anyone else is that the hub sits on a 10.x address. Proxied (orange)
   would send the traffic through Cloudflare, which cannot reach a private address.

   The other way is local DNS records on the Ubiquiti gateway, with the same two names pointing at
   10.1.4.4; the laptop must then use the gateway for DNS. If the gateway cannot hold a wildcard, each project's editor name needs a
   record of its own, so the Cloudflare records are the simpler choice. Either way the token in
   step 1 is still needed: the certificate is proven through the public zone.

3. **Three lines in this checkout's `.env`** (a fourth, `CLOUDFLARE_TOKEN_GID`, when the token's
   group is not 1000):

   ```sh
   LAN_BIND_IP=10.1.4.4
   HUB_DOMAIN=hub.redact.digital
   EDITOR_DOMAIN=edit.redact.digital
   ```

   `HUB_DOMAIN` adds `https://hub.redact.digital` to the origins the hub accepts
   (`WS_ALLOWED_ORIGINS`); without it the hub refuses every write and websocket from the LAN page. `EDITOR_DOMAIN`
   moves every editor to `https://p<id>.edit.redact.digital` (`EDITOR_PUBLIC_ORIGIN`), so with it
   set the editors open only through Caddy. `HUB_DOMAIN` also becomes `HUB_PUBLIC_URL`, the address
   the proof comment on each GitHub pull request links to (the comment is posted only with
   `APP_ENV=production`; `HUB_PUBLIC_URL` can be set in `.env` to name another address). Do not put `COMPOSE_PROFILES=lan` in `.env`: worktrees
   copy it, and their stacks would then try to take port 443 too.

   Two more `.env` lines set who may use server access to ssh to internal addresses; both are
   empty (unset) by default, and compose passes them to the `server` service:

   ```sh
   HUB_ADMIN_USER_ID=1
   HUB_SELF_ADDRESSES=hub.redact.digital,editor.redact.digital
   ```

   `HUB_ADMIN_USER_ID` is the one user id that may ssh to internal addresses (private ranges, the
   hub's own host); everyone else is blocked from those. `HUB_SELF_ADDRESSES` is the hub's own public
   IP addresses or host names, as a comma list. They are looked up fresh at every connect and added
   to the block list for everyone except the hub admin, so a public IP that changes needs no edit.
   A malformed entry stops the hub at start; a host name is not looked up at start. **If a listed
   name can't be resolved, other users' connections are refused until it can.**

4. **Start it, the first time against Let's Encrypt's staging service**, which has no rate limits
   and issues certificates no browser trusts:

   ```sh
   ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory \
     docker compose --profile lan up -d
   docker compose logs caddy | grep -E 'certificate obtained|error'
   ```

   Two lines saying `certificate obtained successfully` (one per name) mean the token and the
   zone work. Then the real one:

   ```sh
   docker compose --profile lan up -d caddy
   docker compose logs caddy | grep -E 'certificate obtained|error'
   ```

5. **Check it.** From the laptop, `https://hub.redact.digital` shows the sign-in page with a valid
   certificate, and `curl https://hub.redact.digital/api/v1/health` answers `{"ok":true}`. On this
   machine, `ss -ltn | grep -v -E '127\.0\.0\.1|\[::1\]'` lists 10.1.4.4:443 and nothing of the
   hub's beside it.

Caddy renews the certificates itself, well before they run out, and keeps them and its ACME account
in the `caddy_data` volume, so a restart asks Let's Encrypt for nothing. `caddy` and `client-build`
restart with Docker; a plain `docker compose up -d` later leaves them running.

## Rolling back to loopback only

```sh
docker compose stop caddy client-build
```

The LAN no longer reaches anything. To bring the editors back to `http://p<id>.editor.localhost`,
remove `EDITOR_DOMAIN` from `.env` and run `docker compose up -d server`. Setting `LAN_BIND_IP`
back to 127.0.0.1 (or removing it) keeps Caddy on this machine's loopback the next time the
profile starts it.

## Reaching the hub from outside

A second Cloudflare tunnel, with its own connector `hub-tunnel`, carries `hub.redact.digital` to
`caddy`, behind a Cloudflare Access app that admits the owner's email only. The editors
(`*.edit.redact.digital`) stay LAN-only: names two levels deep need Cloudflare's Advanced
Certificate Manager, which the free plan lacks. The connector is not `cloudflared` of the artifact
share (docs/artifact-sharing.md), which stays on the `share` network with no path to the hub.

`hub-tunnel` runs only with the `hub-tunnel` compose profile, as a non-root user with a read-only
filesystem, no capability and `no-new-privileges`. It joins `edge`, beside `caddy` and the hub, and
dials Cloudflare out through that network's route. Its token is `CLOUDFLARE_HUB_TUNNEL_TOKEN` in
`.env`; compose refuses to start the profile without it.

The origin is `https://caddy:8443` with _Match SNI to host_ on: cloudflared sends the public name
`hub.redact.digital` as the server name, Caddy answers it on its Let's Encrypt certificate,
verification stays on, and the Host header stays the public name, which the session cookie and the
Origin check depend on. Without Match SNI to host, cloudflared sends the name `caddy`, Caddy fails
the handshake with `tls: internal error`, and the visitor gets a 502. Websockets pass through
unchanged.

**Client addresses.** Behind the tunnel the hub's socket peer is `caddy`, and the last
`X-Forwarded-For` entry Caddy wrote is the connector's address; the client is in the
`CF-Connecting-IP` header, which Cloudflare sets and Caddy passes through. The hub reads
`CF-Connecting-IP` only when the peer is `caddy` and that last entry is an address of the
`hub-tunnel` service. A LAN client's own `CF-Connecting-IP` is ignored, because Caddy writes the
client's own address as the last entry.

**Do not add a route to `server:3200` or `server:3300`.** The connector shares `edge` with the
hub's ports, so such a route would skip Caddy.

### Setting it up

Do these in order, so that the hub is never public without Access in front of it and the home
network never loses it.

1. **Local DNS first.** On the Ubiquiti gateway, a local record `hub.redact.digital` → `10.1.4.4`,
   and the laptop uses the gateway for DNS. Without it the home network would follow the public
   name through Cloudflare and Access once step 5 is done. In UniFi Network 11.x: Settings › Policy
   Table › Create New Policy › DNS, Type Host (A), Domain Name `hub.redact.digital`, IP Address
   `10.1.4.4`.
2. **Deploy the code**: the hub change that closes sign-up and reads the tunnel's client address,
   and this compose change.
3. **Create the tunnel and start the connector.** In the Cloudflare dashboard, Zero Trust, then
   Networking › Tunnels (or Networks › Connectors) › Create a tunnel › Cloudflared, named `hub`.
   Copy the token it shows. The wizard will not go on without a live connector, so start it first.
   Put the token in `.env` so that exactly one `CLOUDFLARE_HUB_TUNNEL_TOKEN` line is there: delete
   any existing line, such as a `not-set-yet` placeholder, before adding it, so that no stale value
   is left beside it:

   ```sh
   sed -i '/^CLOUDFLARE_HUB_TUNNEL_TOKEN=/d' .env
   echo 'CLOUDFLARE_HUB_TUNNEL_TOKEN=<the token>' >> .env
   grep -c '^CLOUDFLARE_HUB_TUNNEL_TOKEN=' .env   # must print 1
   docker compose --profile hub-tunnel up -d hub-tunnel
   docker compose logs hub-tunnel | grep -i 'registered tunnel connection'
   ```

   The tunnel shows Healthy in the dashboard. Add no route yet.

4. **Create the Access app before any route exists.** Access controls › Applications › Add an
   application › Self-hosted. Application domain `hub.redact.digital`, no path. Session duration
   2 weeks. Policy: action Allow, include Emails, your address and no one else, and no other
   policy. Save it, then open the app's Additional settings and copy the AUD tag, which the hub
   needs only if it verifies the Access token.
5. **Add the route.** The `hub` A record (`10.1.4.4`) must go first: Cloudflare will not make the
   route while it exists. In the zone's DNS page delete the A record `hub`; keep `*.edit`. Then on
   the tunnel's own page (Networking › Tunnels › `hub` › Published application routes, from the
   tunnel's page because the wizard won't go on without a connector) add: hostname
   `hub.redact.digital`, service type `HTTPS`, and the Service URL `https://caddy:8443` as one value
   (the scheme is required). Under Additional application settings › TLS, turn Match SNI to host on.
   Leave Disable TLS certificate verification off and HTTP Host Header empty. Cloudflare creates the
   proxied CNAME `hub` itself.
6. **Check from outside.** Between steps 5 and 6 the name can answer the old way for a few minutes:
   DNS caches hold the old A record, so a device may still reach `10.1.4.4` or fail. Test from a
   phone off Wi-Fi: `https://hub.redact.digital` must show the Cloudflare Access sign-in, then the
   hub's own sign-in after your email's code, and live sessions must update without a reload. On
   the home network the same name goes to `10.1.4.4` through the gateway's record, with no Access
   page.

### The one inbound path: GitHub's webhook

GitHub cannot sign in to Access, so one path is open to the internet: **`POST
https://hub.redact.digital/api/v1/webhooks/github`**. The hub verifies GitHub's HMAC signature on
every delivery and refuses an unsigned or wrongly signed one; the edge only lets the request
through. Every other path and method on `hub.redact.digital` keeps the Access sign-in and Cloudflare's
protections. Three objects in Cloudflare make the exception, and `scripts/cloudflare-webhook-ingress.ts`
declares and applies them:

| Object                                  | What it does                                                                                                                                                                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access app `ai-hub-github-webhook`      | A second self-hosted app, destination `hub.redact.digital/api/v1/webhooks/github`, with one Bypass policy (everyone). Access picks the most specific path, so the login app `ai-hub-main` keeps every other path. The script never writes to `ai-hub-main`. |
| WAF custom rule (zone `redact.digital`) | For host `hub.redact.digital`, path `/api/v1/webhooks/github`, method POST: skip the managed rules, Security Level and Browser Integrity Check, which would otherwise challenge a non-browser POST.                                                         |
| Caddy, the tunnel                       | No change: Caddy already forwards `/api/*` to the hub, and the tunnel route is the existing one.                                                                                                                                                            |

Access cannot match on method, and an Access app's path also covers the subpaths under it. That
costs nothing here: the hub serves nothing under that path except the receiver, which answers 405 to
any method but POST, and the WAF skip rule applies to the exact path and POST only, so a subpath
keeps the edge's checks.

There is no allow-list of GitHub's
addresses: the list (`https://api.github.com/meta`, `hooks`) changes several times a year, a stale
list silently drops real deliveries, and the signature is what authenticates the sender.

The script needs a Cloudflare API token of its own (not the Caddy DNS token), created at My Profile ›
API Tokens › Create custom token, with permissions Account › Access: Apps and Policies › Edit, Zone ›
Zone WAF › Edit and Zone › Zone › Read, limited to this account and the zone `redact.digital`. Keep
it in a file only you can read and run, from a checkout of this repository:

```sh
export CLOUDFLARE_INGRESS_TOKEN_FILE=~/.config/ai-hub/cloudflare-ingress-token
bun scripts/cloudflare-webhook-ingress.ts           # the plan: reads Cloudflare, prints, writes nothing
bun scripts/cloudflare-webhook-ingress.ts --apply   # applies it, then reads Cloudflare back and fails on any mismatch
```

It is idempotent: a second run plans nothing, a hand edit to the rule, the app's path or its policy is
put back, and an app whose path was widened is deleted and created again. It only ever creates,
changes or deletes the `ai-hub-github-webhook` app and its own WAF rule: any write whose address is
an Access app with the destination `hub.redact.digital` (the login app) is refused before it is
sent, and the read-back fails if that app differs from before. It also refuses to run if more than
one app is named `ai-hub-github-webhook`, if that name belongs to an app covering the whole host, or
if two WAF rules carry its description.

**Check from outside.** The home network resolves `hub.redact.digital` to `10.1.4.4` and skips
Cloudflare, so a plain `curl` from the LAN proves nothing. Send the request to a Cloudflare edge
address instead, which reaches the hub the way GitHub does:

```sh
EDGE_IP=$(dig +short hub.redact.digital @1.1.1.1 | head -n 1)
curl -si --resolve hub.redact.digital:443:$EDGE_IP -X POST https://hub.redact.digital/api/v1/webhooks/github
curl -si --resolve hub.redact.digital:443:$EDGE_IP https://hub.redact.digital/api/v1/health
```

The first must answer with the hub's own response (a 4xx JSON error, or 404 before the receiver is
deployed), with no `cf-mitigated` header and no Cloudflare page. The second must answer 302 to
`cloudflareaccess.com`.

**Rolling back the webhook path.** `bun scripts/cloudflare-webhook-ingress.ts --remove --apply`
deletes the `ai-hub-github-webhook` app and the WAF rule and reads Cloudflare back. GitHub's deliveries then fail at
the Access sign-in; nothing on the hub changes.

**Applied state (2026-12-24).** The three objects were created through the Cloudflare API with the
script's own request bodies, then read back; `ai-hub-main` was compared field by field before and
after and did not change. Account `0e9225758026c07bb3e48ded321d90d8`, zone `redact.digital`
(`b50dc72bc69be5800e8206cbcb40dd98`):

| Object                                         | Id                                     |
| ---------------------------------------------- | -------------------------------------- |
| Access app `ai-hub-github-webhook`             | `6d70d3aa-0f27-4d32-a07d-6b35141e56d5` |
| its Bypass policy                              | `d62664e1-2df3-4b75-a93b-2cc113c0059f` |
| WAF custom-rules entry point (created with it) | `76d7d386547c48e8afa6ef7730ae51d0`     |
| the skip rule in it                            | `967711cf698548719b249c2140fd7b17`     |
| login app `ai-hub-main` (never written)        | `d5c3f8d3-6108-40c8-a370-4fb7cd8ab732` |

### Rolling back the tunnel

```sh
docker compose stop hub-tunnel
```

Then, in the dashboard, delete the route and the `hub` CNAME and add the A record `hub` →
`10.1.4.4` again (DNS only, grey cloud). The Access app can stay: with no route it guards nothing.

## Rehearsing without a token

`CADDY_TLS=internal` makes Caddy sign its certificates with its own local CA instead of asking Let's
Encrypt, so the whole path runs with no token and no DNS records. Run it on a worktree's stack with
its own ports, beside the real one:

```sh
LAN_BIND_IP=10.1.4.4 CADDY_HOST_PORT=8443 CADDY_TLS=internal \
WS_ALLOWED_ORIGINS=https://hub.redact.digital:8443 EDITOR_PUBLIC_ORIGIN=https://edit.redact.digital:8443 \
CLOUDFLARE_API_TOKEN_FILE=/path/to/any/file \
  docker compose --env-file .env --env-file .env.worktree --profile lan up -d server client-build caddy
docker compose --env-file .env --env-file .env.worktree --profile lan exec -T caddy \
  cat /data/caddy/pki/authorities/local/root.crt > root.crt
curl --cacert root.crt --resolve hub.redact.digital:8443:10.1.4.4 \
  https://hub.redact.digital:8443/api/v1/health
```

Compose wants the secret's file to exist even when it is not read, hence any file at all. The
explicit origins carry the port, since a browser sends it in Origin and Host when it is not 443.

## What changes for the hub

- **The session cookie is `__Host-hub_session`, and `Secure`.** The hub decides by the Host header
  (`server/transport/sessionCookie.ts`): on a non-loopback name it sets and reads only
  `__Host-hub_session`, which a browser takes only over https, with `Secure`, `Path=/` and no
  `Domain`, so no editor page under the same domain can plant one; a `hub_session` cookie sent to
  that name counts for nothing. Loopback keeps `hub_session`, without `Secure`, for the plain-http
  stack. Caddy passes the Host on unchanged, and nothing in the hub reads the request's scheme, so the
  plain http between Caddy and the hub changes nothing. Moving a browser from one name to the other
  signs it out once.
- **Rate limits count the client, not Caddy.** Every request from the LAN arrives from Caddy's
  address, so the hub reads the client from `X-Forwarded-For`, from Caddy only: the hub looks up
  the name `caddy` (`HUB_TRUSTED_PROXY_HOST`), and a request from any other address is counted
  under its own address whatever header it sends. The name is looked up when the hub starts (after
  Caddy's container, when the `lan` profile is on) and again every 10 seconds; a lookup that fails
  for a moment keeps the last address, and one that finds no `caddy` trusts nothing. Caddy trusts no proxy in front of itself, so it
  replaces any `X-Forwarded-For` a client sends with the client's real address
  (`server/transport/clientAddress.ts`). The hub's access log still shows Caddy's address.
- **Through the Cloudflare tunnel, the client is `CF-Connecting-IP`.** A visit from outside goes
  Cloudflare, the `hub-tunnel` connector (cloudflared, on the `edge` network), Caddy, the hub, so
  the hub's peer is Caddy again and the last `X-Forwarded-For` entry Caddy wrote is the connector's
  address. Only when that address is one `hub-tunnel` resolves to (looked up like `caddy`, the name
  is `TUNNEL_CONNECTOR_HOST` in `server/transport/app.ts`) does the hub count the request under
  its `CF-Connecting-IP`, when that is one valid IP address, and else under the connector. A LAN
  client sends its own `CF-Connecting-IP` too, but Caddy writes the client's own address last, so
  the header counts for nothing. With no `hub-tunnel` container the name does not resolve and
  nothing is read from that header.
- **Nobody can sign up.** `POST /auth/signup` answers 403 `Sign-up is closed.` and the client has
  no sign-up page: `SIGN_UP_OPEN` in `server/transport/http/auth.ts` is `false`, and only a code
  change turns it on. Accounts that exist keep signing in.
- **The hub and the editors are one site.** Both names are under `redact.digital`, so the browser
  counts an editor page and the hub as the same site, and sends the hub's `SameSite=Strict` cookie
  with requests an editor page makes to the hub. What refuses them is the hub's Origin check:
  writes and websockets from an editor's origin get 403 (docs/editor.md, "Signing in to an
  editor", has what this changes for the editor's own cookie).
- **Caddy reaches the hub and nothing else.** It sits on the `edge` network, which only it and the
  hub's `server` join, so it has no route to Postgres or Dragonfly; `client-build` has no network
  at all. Caddy holds no Linux capability: it listens on port 8443 inside its container, which
  compose publishes as 443, and reads the token through the file's group.
- **The LAN gets the built client, never the dev server.** `client-build` rebuilds `client/dist`
  within a second or two of a source change; reload the page to see it. The Vite dev server serves
  the source tree, has no sign-in, and has this checkout's `.env` in its reach, so it stays on
  loopback.

## Worktrees

`worktree-birth.sh` copies this checkout's `.env` into every new worktree, `LAN_BIND_IP`,
`HUB_DOMAIN` and `EDITOR_DOMAIN` included. A worktree's stack still never starts Caddy (no profile)
and never sees the token (not in `.env`), but its hub hands out editor addresses under
`edit.redact.digital`, which reach this checkout's hub instead of the worktree's. To open a
worktree stack's editor in a browser, start that stack with `EDITOR_DOMAIN=` (empty) on the command
line, which brings back its `editor.localhost` address.

## Not covered here

Anyone who reaches the hub can still create an account, and any account can change the hub's
settings and services; that is open in `.claude/plans/parked.md`, "Any signed-in user may change
the hub's settings". The entries starting "Editor" there say what the editors on these names leave
open.
