# Sharing an artifact outside the hub

An owner can publish an artifact to a separate service, `hub-share`, which serves a frozen copy on its own host (`share.redact.digital`), never the hub's. This page is the contract: the routes the client builds against, what is served, and what runs where. Code: `server/modules/artifacts/share/`, `hub-share/`, `shared/validation/ArtifactShare.ts`.

## What a share is

- A share belongs to one artifact and one owner. Publishing freezes the artifact's frames at a version into one file, `<linkId>.json`, in the `share_data` volume. `hub-share` reads that file for every request; it holds no database and no hub secret.
- `linkId` is 128 random bits (22 characters, base64url), made by the hub, kept across republishes.
- Frames: an `html` frame gets the artifact policy baked in as the first element of the page, as the viewer injects it at render time. A `markdown` frame is rendered with raw html escaped under a no-script policy. A `repo` frame is read once, at publish, at its ref's present commit. Recordings (`video`, `screenshot`, `api-exchanges`) are left out.
- `hub-share` sends each frame's policy as a `Content-Security-Policy` header with `sandbox allow-scripts`, plus `nosniff`, `no-referrer`, `no-store` and `noindex`. The dead-link page carries no script. The viewer page carries one inline script of its own, only when a share has two or more frames, and its policy allows that script alone, by its sha256 hash. Neither page carries a sandbox header: a sandboxed parent would give its iframe's requests no cookie, and the Access cookie is how an email share's frame is let through.

## Access modes and paths

| Mode     | URL                   | Who may read                                                                        |
| -------- | --------------------- | ----------------------------------------------------------------------------------- |
| `public` | `<origin>/s/<linkId>` | anyone with the link                                                                |
| `email`  | `<origin>/e/<linkId>` | a visitor whose Cloudflare Access JWT carries an email on the share's `emails` list |

A share is served only under the path of its own mode; the other path answers 404. Cloudflare Access sits in front of `/e/*` only, and `hub-share` still verifies the JWT itself. The share's URL opens the viewer page: a bar with the title and "View only", a row of frame tabs when there are two or more frames, and every frame, each in its own sandboxed iframe (`allow-scripts`), all loaded when the page opens with only the chosen one visible. A tab click switches frames with no reload and pushes the tab's URL to the history, so each frame keeps its scroll and input state, and back, forward and a copied link land on the right tab. A modified click (new tab) and a browser with the script blocked follow the tab's plain link. Frame _n_'s viewer page is at `<url>/<n>` and the frame itself, which the iframe loads, at `<url>/<n>/frame`. Every 404 shows the same "This link doesn't work" page, so a stranger cannot tell an expired link from a mistyped one.

`hub-share` answers, for `GET` and `HEAD` only (405 otherwise):

| Status | When                                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------- |
| 200    | the page                                                                                                 |
| 401    | email share with no JWT, or one that is invalid (signature, `kid`, `iss`, `aud`, `exp`)                  |
| 403    | valid JWT whose email is not on the list                                                                 |
| 404    | unknown or malformed link, wrong path for the mode, revoked (file removed), expired, bad frame number    |
| 503    | email share while `ACCESS_TEAM_DOMAIN` / `ACCESS_AUDIENCE` are unset, or Access's keys cannot be fetched |

## Hub routes

All under `/api/v1`, signed-in owner only. An artifact or share of another user answers 404, as a missing one does.

| Route                                           | Answers                                                         | Body                        |
| ----------------------------------------------- | --------------------------------------------------------------- | --------------------------- |
| `POST /artifacts/:id/shares`                    | 201 `ArtifactShareView`                                         | `ArtifactShareCreateSchema` |
| `GET /artifacts/:id/shares`                     | `ArtifactShareView[]`, newest first, revoked included           | none                        |
| `PATCH /artifacts/:id/shares/:shareId`          | 200 `ArtifactShareView`                                         | `ArtifactSharePatchSchema`  |
| `DELETE /artifacts/:id/shares/:shareId`         | 200 `ArtifactShareView`, revoked; asking again answers the same | none                        |
| `POST /artifacts/:id/shares/:shareId/republish` | 200 `ArtifactShareView`                                         | none                        |

- Create: `access` (`public` or `email`), `emails` (required for `email`, none for `public`, at most 50, lower-cased, de-duplicated), optional `version` (pins the share to it; left out follows the latest), optional `expiresAt` (ISO 8601, in the future, `null` for none). The access mode never changes: revoke and make another.
- Patch: at least one of `emails`, `version` (`null` follows the latest again; a number pins and freezes that version), `expiresAt` (`null` clears). Emails and expiry rewrite those settings in the file already published, so a pinned share's pages are not refrozen.
- A share with `pinnedVersion` null follows the artifact: every save republishes it, inside the save's reply. One with a `pinnedVersion` stays frozen.
- A save never fails because a republish failed. The share keeps its old pages, `lastPublishError` says why, in plain words, naming the frame where one is at fault (a failed save, a failed `POST .../republish` and a failed catch-up all record it) and `publishedVersion` lags the artifact's latest version until the next save or `POST .../republish` succeeds.
- Revoke removes the file first, so a failure to remove it leaves the share active, never revoked and still served. The row stays as a record.
- `status` is `active`, `expired` (past `expiresAt`) or `revoked`.
- Errors: 400 invalid input, or nothing shareable (a repo frame that cannot be read, a version with only recordings); 404; 409 a revoked or expired share changed, a pinned share republished, or the share file could not be written (the message says why).

The agent's `artifact_update` reply lists each active share (public or email, follows or frozen at a version, whether the save reached it).

## Running it

- `hub-share` has its own image (`hub-share/Dockerfile`, which copies only `hub-share/`, no packages) and runs as user 65532 on a read-only filesystem with all capabilities dropped, no published port, and `share_data` mounted read-only.
- The hub and `hub-share` have no network path to each other: the hub mounts `share_data` read-write at `/share-data` and writes each file as a temporary file and a rename; that volume is the only link. The hub is not on the `share` network.
- `cloudflared` (profile `share-tunnel`) runs `tunnel run` with `CLOUDFLARE_TUNNEL_TOKEN` and starts only with the profile. It is on the `share` network only. The tunnel's hostname mapping (`share.redact.digital` to `http://hub-share:3400`) is set in the Cloudflare dashboard.

| Variable (root `.env`)                              | Read by                                                  | Meaning                                                                                              |
| --------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `SHARE_PUBLIC_ORIGIN`                               | hub                                                      | start of every share URL; default `https://share.redact.digital`                                     |
| `SHARE_ACCESS_TEAM_DOMAIN`, `SHARE_ACCESS_AUDIENCE` | `hub-share` (as `ACCESS_TEAM_DOMAIN`, `ACCESS_AUDIENCE`) | the Cloudflare Access team domain and the application's audience tag; unset, email shares answer 503 |
| `CLOUDFLARE_TUNNEL_TOKEN`                           | `cloudflared`                                            | the tunnel's token                                                                                   |

Deploying: migration 175 (`artifactShares`) must run before the hub starts, and the hub image is rebuilt so `/share-data` exists and belongs to `bun` (uid 1000). `hub-share/Dockerfile` makes `/share-data` owned by uid 1000 too, so the `share_data` volume belongs to uid 1000 whichever container mounts it first; a volume created before this change keeps its old owner (`docker compose down` and `docker volume rm` of an empty `share_data`, or `chown 1000:1000` on it).
