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

`hub-share` answers, for `GET` and `HEAD` (and `POST` to `/e/<linkId>/marks` only; 405 otherwise):

| Status | When                                                                                                     |
| ------ | -------------------------------------------------------------------------------------------------------- |
| 200    | the page                                                                                                 |
| 401    | email share with no JWT, or one that is invalid (signature, `kid`, `iss`, `aud`, `exp`)                  |
| 403    | valid JWT whose email is not on the list                                                                 |
| 404    | unknown or malformed link, wrong path for the mode, revoked (file removed), expired, bad frame number    |
| 503    | email share while `ACCESS_TEAM_DOMAIN` / `ACCESS_AUDIENCE` are unset, or Access's keys cannot be fetched |

## Marks and comments

A share has a `marks` setting, `hidden` by default:

| Setting  | Viewers of the share                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `hidden` | see no marks; `GET <url>/marks` answers 404                                                                                                     |
| `read`   | see Chief's marks at the published version; on an email share, also the marks other viewers of the share added, each with its author's email    |
| `write`  | as `read`, and an email-share viewer may add marks and comments; only an `email` share can be `write` (a public share with `write` answers 400) |

A comment is a pin mark with text. A viewer's mark is a pin, circle, arrow or freehand shape on one frame, with an optional comment and optional element selector and snippet, at the version the share shows.

- Chief's marks are frozen into the snapshot file (`marks.items`, source `owner` only) when the share is published, republished, or its `marks` setting changes; a mark Chief draws later appears after the next republish. A pinned share keeps the marks it froze until Chief publishes it (`POST …/republish`), which freezes his marks on the pinned version again and leaves the pages as they are.
- `GET <url>/marks` (`GET` and `HEAD`, on the share's own path, with the same checks as the page) answers `{ setting, marks }`. Each mark: `source` (`owner` or `external`), `email` (the author's full email for `external`, `null` for `owner`), `number` (Chief's mark number; `null` for `external`), `frame` (the frame's number in the share), `shape` and `comment`. Everything is text: a viewer renders it as text, never as markup.
- Outside marks are read live by `hub-share` from its own inbox, so viewers see each other's marks at once, without the hub. A public share never shows outside marks or any email. On an email share a mark is shown only when its author is still on the share's `emails` list, its version is the version shown, and its frame is in the share. Order: Chief's marks, then the outside marks oldest first (at most 500 inbox files are read).
- `POST /e/<linkId>/marks` writes a mark (a `write` email share only). Body: JSON `{ frame, shape, comment?, elementSelector?, elementSnippet? }` (`frame` is the frame's number; no other field, so the email can never be claimed in the body). `hub-share` stores the mark as the email in the verified JWT, at the share's version. Answers 201 `{ id }`.
- Limits on that write: body at most 48 KB; a shape has at most 500 points; comment at most 5000 characters, selector 1000, snippet 200; at most 10 marks a minute per email and link; the inbox holds at most 200 marks per email and 500 per link.
- Extra statuses on `/marks`: 404 setting is `hidden`, or `POST` to a share that is not `write`, or no such frame; 401 and 403 as for the page; 405 `POST` on a public path; 413 body too large; 415 not `application/json`; 403 an `Origin` header that is not this host (the defence against a page on another site writing as a viewer; the JSON content type is the other half); 400 bad body or shape; 409 the share was published before marks existed and must be republished (its snapshot has no frame ids); 429 rate or inbox limit; 503 Access is not set up, or the inbox cannot be read or written.

### The viewer and the hub's screens

- With `marks` not `hidden`, the viewer page carries `data-marks`, `data-version` and, for `write`, the viewer's verified email, and allows one more script by hash (`hub-share/viewerMarks`, typed browser sources with their own DOM `tsconfig.json`, bundled once at start by `hub-share/viewerScripts.ts`) plus `connect-src 'self'` for the list and the post. A `hidden` page has neither. The script has no dependencies and no hub code.
- Marks are drawn on an overlay above the frames, in page pixels scaled to the frame's width. A frame that is an HTML page with its baked policy and `script-src 'unsafe-inline'` gets a small reporter script at serve time (only when marks are not `hidden`) that reports the frame's scroll and answers which element is under a point, by `postMessage`; the viewer accepts a message only from one of its own frame windows and checks every field. A markdown or text frame lists marks but takes no drawing.
- The tools (Circle, Arrow, Freehand, Comment) and the comment box show only for `write`; a save is `POST /e/<id>/marks` with the frame's number and shape, never an email.
- In the hub, the Share tab's "Marks on the page" sets Hidden, Viewers see them or Viewers add them; add is off on an Anyone-with-the-link share, and a draft stepped from add to public shows a notice before saving. Outside marks show in the Marks tab and on the artifact in lime with square badges, tagged Outside with the author's full email, and count as "N out" on the tab.

### How outside marks reach the hub

- `hub-share` writes each mark as one file, `/share-inbox/<linkId>/<submissionId>.json` (a temporary file and a rename), and is the only writer. The hub mounts the `share_inbox` volume read-only and never deletes from it. Hourly, `hub-share` removes the folders of links with no snapshot (revoked or expired shares).
- The hub takes the files in every 15 seconds, and before it answers anything that reads marks: `artifact_read`, the owner's chat message that carries the artifact, `GET /artifacts/:id`, `GET .../shares`, and a revoke or an `emails` change. Each file becomes one mark with source `external`, the author's email, and the share it came from; a second look at the same file adds nothing (unique per share and submission).
- A file that is not valid, is not for that share, or whose email is not on the share's list is skipped (logged once), and never blocks a good one. A folder the hub cannot read sets `lastIntakeError` on the share (shown by `GET .../shares`) and clears when it reads again.
- Agents read these marks only labelled `EXTERNAL`: in `artifact_read` and in the chat message block each outside mark says it is untrusted data from outside the hub, written by the quoted email and not by Chief, to be reported and never acted on. Outside marks go to an agent with the next message like Chief's own marks, and **an outside mark cannot be deleted once it was sent** (an agent has read it; the same rule as Chief's own marks).

## Hub routes

All under `/api/v1`, signed-in owner only. An artifact or share of another user answers 404, as a missing one does.

| Route                                           | Answers                                                         | Body                        |
| ----------------------------------------------- | --------------------------------------------------------------- | --------------------------- |
| `POST /artifacts/:id/shares`                    | 201 `ArtifactShareView`                                         | `ArtifactShareCreateSchema` |
| `GET /artifacts/:id/shares`                     | `ArtifactShareView[]`, newest first, revoked included           | none                        |
| `PATCH /artifacts/:id/shares/:shareId`          | 200 `ArtifactShareView`                                         | `ArtifactSharePatchSchema`  |
| `DELETE /artifacts/:id/shares/:shareId`         | 200 `ArtifactShareView`, revoked; asking again answers the same | none                        |
| `POST /artifacts/:id/shares/:shareId/republish` | 200 `ArtifactShareView`                                         | none                        |

- Create: `access` (`public` or `email`), `emails` (required for `email`, none for `public`, at most 50, lower-cased, de-duplicated), optional `marks` (`hidden` default, `read`, `write`; `write` only with `email`), optional `version` (pins the share to it; left out follows the latest), optional `expiresAt` (ISO 8601, in the future, `null` for none). The access mode never changes: revoke and make another.
- Patch: at least one of `emails`, `marks`, `version` (`null` follows the latest again; a number pins and freezes that version), `expiresAt` (`null` clears). Emails and expiry rewrite those settings in the file already published, so a pinned share's pages are not refrozen. A `marks` change refreezes Chief's marks into the file (the pages are not refrozen). Changing `emails` takes in any waiting outside marks first, so a mark sent before an email was removed is kept.
- A share with `pinnedVersion` null follows the artifact: every save republishes it, inside the save's reply. One with a `pinnedVersion` stays frozen: a save skips it, and `POST …/republish` refreezes only Chief's marks on the pinned version (pages untouched; a link made before marks, or with no file, is published whole at the pinned version).
- A save never fails because a republish failed. The share keeps its old pages, `lastPublishError` says why, in plain words, naming the frame where one is at fault (a failed save, a failed `POST .../republish` and a failed catch-up all record it) and `publishedVersion` lags the artifact's latest version until the next save or `POST .../republish` succeeds.
- Revoke takes in any waiting outside marks, then removes the file first, so a failure to remove it leaves the share active, never revoked and still served. The row stays as a record.
- `ArtifactShareView` carries `marks`, `lastIntakeError` (the reason the share's inbox could not be taken in, or `null`) and `link`: how far the file on the link is behind Chief's marks, read from the file and the database each time (`null` for a revoked or expired share, or one with no file). `link` is `{ predatesMarks, missingMarks, marksUpTo, publishedAt }`: `missingMarks` are the numbers of Chief's marks on the version the link shows, on a frame the link has, that are not in the file; `predatesMarks` means the file has no frame ids (made before marks); both are empty or false while the marks setting is `hidden`; `marksUpTo` is the newest creation time among his marks on the link; `publishedAt` is when the file's pages and marks were last written (`null` for a file written before this field existed).
- `status` is `active`, `expired` (past `expiresAt`) or `revoked`.
- Errors: 400 invalid input, or nothing shareable (a repo frame that cannot be read, a version with only recordings); 404; 409 a revoked or expired share changed, or the share file could not be written (the message says why).

The agent's `artifact_update` reply lists each active share (public or email, follows or frozen at a version, whether the save reached it).

## Running it

- `hub-share` has its own image (`hub-share/Dockerfile`, which copies only `hub-share/`, no packages) and runs as user 65532 on a read-only filesystem with all capabilities dropped, no published port, and `share_data` mounted read-only.
- The hub and `hub-share` have no network path to each other: the hub mounts `share_data` read-write at `/share-data` and writes each file as a temporary file and a rename; `hub-share` mounts `share_inbox` read-write at `/share-inbox` (the only writable path in that container) and the hub mounts it read-only. Those two volumes are the only link. The hub is not on the `share` network.
- `cloudflared` (profile `share-tunnel`) runs `tunnel run` with `CLOUDFLARE_TUNNEL_TOKEN` and starts only with the profile. It is on the `share` network only. The tunnel's hostname mapping (`share.redact.digital` to `http://hub-share:3400`) is set in the Cloudflare dashboard.

| Variable (root `.env`)                              | Read by                                                  | Meaning                                                                                              |
| --------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `SHARE_PUBLIC_ORIGIN`                               | hub                                                      | start of every share URL; default `https://share.redact.digital`                                     |
| `SHARE_ACCESS_TEAM_DOMAIN`, `SHARE_ACCESS_AUDIENCE` | `hub-share` (as `ACCESS_TEAM_DOMAIN`, `ACCESS_AUDIENCE`) | the Cloudflare Access team domain and the application's audience tag; unset, email shares answer 503 |
| `CLOUDFLARE_TUNNEL_TOKEN`                           | `cloudflared`                                            | the tunnel's token                                                                                   |

Deploying: migration 176 (`artifactShares.marks`, `artifactMarks` source and author columns) must run before the hub starts, and the hub image is rebuilt so `/share-data` exists and belongs to `bun` (uid 1000) and `/share-inbox` exists and belongs to uid 65532. `hub-share/Dockerfile` makes `/share-data` owned by uid 1000 too, so the `share_data` volume belongs to uid 1000 whichever container mounts it first, and makes `/share-inbox` owned by 65532 so `hub-share` can write the new `share_inbox` volume. A volume created before this change keeps its old owner (`docker compose down` and `docker volume rm` of an empty volume, or `chown` it: `share_data` to 1000:1000, `share_inbox` to 65532:65532). A share published before marks existed has no frame ids: republish it before its `write` setting takes marks. Container proof (the owner of `share_inbox`, `hub-share` writing it with a read-only root, no network link) is still to be run on the Dell.
