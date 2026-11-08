# Findings: the editor's sign-in cookie in real browsers

<!-- cspell:words Partitioned webkit -->

For Patrick and whoever next changes how a browser signs in to an editor
(`server/modules/editor/signIn.ts`, docs/editor.md, "Signing in to an editor"). Every result below
is from a run on 2026-11-07 in the `login` worktree's stack (hub client on `http://localhost:5731`,
editor proxy on `:3631`, real openvscode-server 1.109.5 in the sandbox), driven by Playwright 1.63.0
(Chromium, Firefox and WebKit builds from `mcr.microsoft.com/playwright:v1.63.0-noble`) in a
throwaway container on the host's network. The scripts were deleted after the run.

## Verdict

The hub_editor cookie is `HttpOnly; SameSite=None; Secure; Partitioned`, host-only, on
`Path=/<launchId>/`. With it the Editor works end to end in Chromium and Firefox. It cannot work in
WebKit (Safari) with any cookie attributes, because WebKit keeps no cookie a cross-site frame sets.

## The whole flow, per browser

Sign up through the hub's API, make a project and an owner worktree, open
`/projects/<id>/editor`, then check each step.

| check                                                         | Chromium                          | Firefox                       | WebKit                 |
| ------------------------------------------------------------- | --------------------------------- | ----------------------------- | ---------------------- |
| the frame's first load carries the ticket                     | yes                               | yes                           | yes                    |
| the proxy answers it 302, then 200 on the url without it      | yes                               | yes                           | 302, then 401          |
| the workbench (`.monaco-workbench`) loads                     | yes                               | yes                           | no                     |
| its websockets connect and carry frames                       | yes (2)                           | yes (2)                       | none                   |
| the frame's URL and `document.referrer` hold no ticket        | yes                               | yes                           | yes                    |
| no later request's URL or Referer holds the ticket            | yes                               | yes                           | yes                    |
| the frame reloaded on its own (cookie, no ticket) loads again | yes                               | yes                           | no (401)               |
| a sign-out closes the open editor websockets                  | yes                               | yes                           | nothing was open       |
| after the sign-out the cookie gets 401                        | yes                               | yes                           | yes (it had no cookie) |
| the browser's stored cookie                                   | partitioned on `http://localhost` | stored, SameSite=None, Secure | none                   |

## The attributes, measured

A page on `http://localhost:4000` framing `http://w9.editor.localhost:4001`, whose answer sets the
cookie and redirects to a page that reports whether it came back; then the frame reloaded alone.
"sent/sent" is the first load and the reload.

| attributes                           | Chromium  | Firefox   | WebKit  |
| ------------------------------------ | --------- | --------- | ------- |
| `SameSite=Lax`                       | missing   | missing   | missing |
| `SameSite=Lax; Secure`               | missing   | missing   | missing |
| `SameSite=None` (no Secure)          | missing   | missing   | missing |
| `SameSite=None; Secure`              | sent/sent | sent/sent | missing |
| `SameSite=None; Secure; Partitioned` | sent/sent | sent/sent | missing |

- The hub's page and an editor are two sites (`localhost` and `editor.localhost`), so a Lax cookie
  set inside the frame is dropped, and `SameSite=None` needs `Secure`. Chromium and Firefox accept
  `Secure` from plain http on a `*.localhost` host, which they count as a secure context, so the
  hub's own "no Secure on loopback" rule (`transport/sessionCookie.ts`) does not carry over here.
- `Partitioned` changes nothing in either browser today and is kept: it holds the cookie to the hub
  as the top-level site, so a page on any other site that frames or fetches an editor url gets no
  cookie, and it keeps working where third-party cookies are blocked unless partitioned (both read
  from the CHIPS rules, not run). Chromium stored it with the partition key `http://localhost`.
- WebKit, top-level on the editor's host (no frame): `SameSite=Lax` is kept, `SameSite=None; Secure`
  over http is not. In the frame it keeps none of them. So two things stop it, either of which is
  enough: it blocks cookies in a cross-site frame, and it refuses `Secure` over http.

## What would make WebKit work

Not built; a decision for Patrick. Serving the hub on the same site as the editors (the hub at
`editor.localhost`, the editors at `w<id>.editor.localhost`) would make the frame first-party, where
WebKit keeps a `SameSite=Lax` cookie without `Secure`. It also puts every project's editor page on
the hub's own site, so the browser would send the hub's SameSite=Strict `hub_session` cookie on
requests those pages make to the hub, leaving the hub's Origin check on writes as the only guard.
