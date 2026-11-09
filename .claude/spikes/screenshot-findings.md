# Spike: agents screenshot their own HTML mockups with Playwright's headless Chromium

<!-- cspell:words bwrap chromium gbm gallium libllvm libz mesa swiftshader fontconfig dpkg userns xkb atspi libdrm nspr nss pacifico woff crc crc32c googleapis esrp -->

For the engineer planning "agents can screenshot their own HTML mockups and share them with
share_image" as a Toolchain (`docs/toolchains.md`, `server/modules/toolchains/definition.ts`).
Every claim comes from a run on 2026-11-09 in the `screenshot-spike` worktree
(`screenshot-spike-bbe2cf67`), in one-off containers started with `docker run` on the server's
`security_opt` (seccomp.json, apparmor=unconfined, systempaths=unconfined), user `bun`, never the
compose stack (no postgres was started). Base image `ai-hub:latest` (`oven/bun:1.4.4`, Debian 13.7,
x86_64 glibc, 1,163,546,434 bytes). Versions: playwright-core 1.65.0 (npm `latest`), which pins
Chromium 158.0.8127.18 (browsers.json revision 1254), Bun 1.4.4.

Every sandbox run used the production recipe: `sandboxArgs` from `server/modules/sandbox/bwrap.ts`
with a real `openEgress` proxy and the real relay, called by `screenshot/sandbox-run.ts` (the
toolchains spike's harness, unchanged): fresh scratch HOME at `/home/bun`, its own `/tmp`, the
project folder (`/worktrees/spike/proj`) read-write, each toolchain folder `--ro-bind`ed at its own
path, `--unshare-all --disable-userns --cap-drop ALL`. No network was needed (local files only).

## Verdict

It works, in the production sandbox, under Bun, with a 38 MB image change. Four things in the way
that the brief did not name are below.

- **Size:** headless-shell is a 132 MB zip and 295 MB unpacked (287 files). `playwright-core`
  is a 3.2 MB tarball, 14 MB unpacked, no dependencies. `playwright-core` plus headless-shell is
  enough: no `playwright` package, no full Chromium.
- **Libraries:** the binary needs 20 sonames the image lacks (more than the five the brief listed:
  also glib, X11, xcb, Xcomposite/Xdamage/Xext/Xfixes/Xrandr, atspi, atk-bridge). Installing them
  the normal way is **+314 MB** (`docker image ls`: 1.16 GB to 1.48 GB) because `libgbm1` depends on
  `mesa-libgallium` and `libllvm19` (127 MB) and `libz3-4` (27 MB). Installing `libgbm1` with
  `dpkg --force-depends` and leaving mesa out is **+38 MB** (1.20 GB) and every screenshot still
  works, but it leaves apt reporting broken dependencies. That is a plan decision (section 2).
- **Sandbox:** launches and screenshots inside the production bwrap recipe. Chromium's own sandbox
  cannot start there (`No usable sandbox!` FATAL, confirmed), so `--no-sandbox` is needed, and
  Playwright adds it by default. /dev/shm does not matter.
- **Driving:** **Bun alone is enough, Node is not needed.** `bun playwright-core/cli.js screenshot`
  and a 30-line `playwright-core` script both worked under Bun 1.4.4 with no changes. The CLI is the
  simplest, and it needs a specific folder layout (`PLAYWRIGHT_BROWSERS_PATH`, section 4).
- **Checksum: no vendor sha256 exists for the headless-shell archive.** The npm package has a
  registry sha512 (verified). Chrome for Testing publishes only an md5 and a crc32c, in HTTP headers
  and the GCS object API, no sha256, and its version JSON carries no hashes at all. The toolchain
  contract (`Archive.sha256`) needs a digest we pin ourselves, or a widened contract (section 5).
- **Zip:** the headless-shell archive is a `.zip`, and the image has no `unzip`, no Python, and
  `Bun.Archive` cannot read zips (`ReadError`). A 60-line Bun extractor (`unzip.ts`) did it in 2.3
  s, or `unzip` is 387 KiB from Debian.
- **Fonts:** with no fonts at all, text in generic families is **invisible**, not tofu; a web font
  from the page folder still works. Liberation + DejaVu (6.6 MB) with a `fonts.conf` in a read-only
  folder, pointed to by `FONTCONFIG_FILE`, fixes it with nothing added to the image.
- **Output and time:** web font, CSS and `<img>` render correctly (screenshots below). One
  screenshot is 1.0 to 2.0 s wall clock in the sandbox, depending on host load, almost all of it
  the 0.8 to 1.4 s browser launch.
- **Playwright's pin:** 1.65 pins Chrome 158, which is Chrome for Testing's Beta channel; CfT Stable
  is 157.

## 1. Size

`playwright-core` 1.65.0 from the npm registry (`registry.npmjs.org/playwright-core/-/playwright-core-1.65.0.tgz`):

| artifact                                 | download               | unpacked                                       |
| ---------------------------------------- | ---------------------- | ---------------------------------------------- |
| playwright-core 1.65.0                   | 3,232,467 B (3.2 MB)   | 13,969,978 B (14.0 MB), 116 files              |
| playwright 1.65.0 (not needed)           | n/a                    | 5,063,827 B on top, depends on playwright-core |
| chromium-headless-shell 158.0.8127.18    | 131,998,580 B (132 MB) | 295,387,756 B (283 MiB), 287 files             |
| full chromium 158 (`chrome-linux64.zip`) | 207,460,506 B (207 MB) | 431,334,351 B, 309 files (zip listing only)    |

- `playwright-core` has **no dependencies** (`dependencies: none`, `engines: node >= 20`,
  `bin: cli.js`). The `playwright` package only adds a test runner and the same core. Headless-shell
  alone is the "smallest Chromium" Patrick asked for: 137 MB less to unpack than the full browser.
- What is in headless-shell: `chrome-headless-shell` 216.6 MB, `libvk_swiftshader.so` 4 MB (software
  GL), `icudtl.dat` 10.8 MB, `.pak` files, `locales/`, `hyphen-data/`. It also ships `deb.deps`,
  which lists the Debian dependencies Google intends (it names `fonts-liberation`, `libgtk-3-0`,
  `libcups2` and so on; the binary itself does not link gtk or cups, see section 2).
- Layout of a Playwright install of it: `<cache>/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell`
  plus an empty `INSTALLATION_COMPLETE` marker beside that folder. The 1254 is `revision` in
  `browsers.json`.

## 2. System libraries and image growth

Commands: `ldd chrome-headless-shell | grep 'not found'` in the stock image, then
`.claude/spikes/screenshot/Dockerfile.libs` and `Dockerfile.libs-nogallium` (throwaway images
`ai-hub-spike-shot:1` and `:2`).

Missing on today's image, per `ldd` (20): libglib-2.0, libgobject-2.0, libgio-2.0, libnspr4,
libnss3, libnssutil3, libatk-1.0, libatk-bridge-2.0, libatspi, libdbus-1, libX11, libxcb,
libXcomposite, libXdamage, libXext, libXfixes, libXrandr, libgbm, libxkbcommon, libasound. The
four helper libraries in the zip (`libEGL`, `libGLESv2`, `libvk_swiftshader`, `libvulkan`) have
none missing. `libexpat` is present, as the brief said.

Debian packages that provide them, installed with `--no-install-recommends`:
`libglib2.0-0t64 libnspr4 libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libdbus-1-3 libx11-6
libxcomposite1 libxdamage1 libxext6 libxfixes3 libxrandr2 libxcb1 libxkbcommon0 libasound2t64
libatspi2.0-0t64 libgbm1`.

| variant                                                  | packages added | `docker image ls` (disk) | growth        | content size |
| -------------------------------------------------------- | -------------- | ------------------------ | ------------- | ------------ |
| `ai-hub:latest`                                          |                | 1.16 GB (1,163,546,434)  |               | 309 MB       |
| **A:** the normal apt install above                      | 46             | 1.48 GB (1,477,314,073)  | **+313.8 MB** | 388 MB       |
| **B:** same, but `libgbm1` via `dpkg -i --force-depends` | 28             | 1.20 GB (1,201,848,078)  | **+38.3 MB**  | 318 MB       |

- Variant A's 46 packages: the 28 of variant B plus `mesa-libgallium`, `libllvm19`, `libz3-4`,
  `libelf1t64`, `libedit2`, `libxml2`, `libsensors5`, `libsensors-config`, `libdrm-amdgpu1`,
  `libdrm-intel1`, `libpciaccess0`, `libx11-xcb1`, `libxcb-dri3-0`, `libxcb-present0`,
  `libxcb-randr0`, `libxcb-sync1`, `libxcb-xfixes0`, `libxshmfence1`. The three big ones are
  `libllvm19` 126.7 MB, `mesa-libgallium` 41.6 MB and `libz3-4` 27.1 MB, all dragged in by
  `libgbm1`'s hard dependency on `mesa-libgallium`.
- Variant B's 28 packages (installed sizes in KiB, biggest first): `xkb-data` 6911 (a hard dependency
  of `libxkbcommon0`, not skippable), `libnss3` 4479, `libglib2.0-0t64` 4449, `libx11-6` 1638,
  `libx11-data` 1576, `at-spi2-common` 1348, `libasound2t64` 1265, `libdbus-1-3` 445, `libnspr4`
  321, `libxkbcommon0` 317, `libxcb1` 301, `libatk-bridge2.0-0t64` 280, `libatspi2.0-0t64` 279,
  `libatk1.0-0t64` 206, then 14 more under 200 each (`libasound2-data`, `libxi6`, `libxext6`,
  `libdrm2`, `libgbm1`, `libwayland-server0`, `libxrender1`, `libxrandr2`, `libxdmcp6`,
  `libxfixes3`, `libdrm-common`, `libxau6`, `libxdamage1`, `libxcomposite1`). `libgbm1` in B needs
  only `libdrm2`, `libwayland-server0` and `libexpat1`.
- Why B works: headless-shell links `libgbm.so.1` (so it must exist to load) but with SwiftShader
  and no GPU never creates a gbm device, so the Gallium driver that `libgbm` would `dlopen` is never
  needed. Every screenshot in this spike ran on variant B.
- B's cost: `dpkg` marks `libgbm1` as having an unmet dependency, so any later `apt-get install` in
  that image refuses with `Unmet dependencies` (reproduced: `apt-get install -s fonts-liberation`
  failed). A Dockerfile that adds these in its last apt step is fine; one that installs anything
  after them is not. A cleaner variant of the same idea is a stub, or a copy of `libgbm.so.1` plus
  `libdrm`/`libwayland-server` placed in the toolchain folder and put on `LD_LIBRARY_PATH` by the
  definition's `environment`. That was not run.
- A needs no hack and is 276 MB heavier. Patrick/plan decision: A (clean, +314 MB), B (+38 MB,
  documented dpkg flag), or a toolchain-folder stub (nothing in the image but 0.5 MB, untested).
- Verified for A only up to `chrome-headless-shell --version` and `ldd` (0 not found); the
  screenshots all ran on B, and A's set is a superset.

## 3. Sandbox

Commands (from `.claude/spikes/screenshot/dr.sh`): `bun sandbox-run.ts --cwd /worktrees/spike/proj
--ro <chromium folder> --ro <playwright-core folder> -- '<command>'`.

| run                                                          | result                                                                      |
| ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| raw `chrome-headless-shell --screenshot=` in bwrap, no flags | **FATAL** `No usable sandbox!` ... `you can try using --no-sandbox`, exit 2 |
| same with `--no-sandbox`                                     | works, 397 ms, PNG written                                                  |
| Bun + playwright-core, no flags passed by us                 | works, because Playwright adds `--no-sandbox` itself                        |
| playwright CLI, no flags                                     | works                                                                       |

- **Required flag: `--no-sandbox`**, and the reason is the one expected. bwrap runs with
  `--unshare-user --disable-userns --cap-drop ALL`, so Chromium cannot create the user namespace
  its own sandbox is built on, and there is no setuid helper in the zip.
- **Playwright already passes it.** `lib/coreBundle.js:45187`: `if (options.chromiumSandbox !== true)
chromeArguments.push("--no-sandbox")`. It also passes `--disable-dev-shm-usage` in its default
  switches (line 36591). So neither the script nor the CLI needs a flag from us.
- **Security cost:** without Chromium's sandbox a renderer exploit runs with the browser process's
  rights, with no second boundary between page JS and the browser. Here the browser already sits
  in the same bwrap as the agent's own shell: no network but loopback (plus the egress proxy if
  wired), the root and `/usr`, `/etc` and the toolchain folders read-only (verified: `touch` there
  fails with `Read-only file system`), only the project, HOME and /tmp writable, no capabilities, all
  other processes invisible. A compromised renderer therefore gets what the agent's own shell
  already has, no more. The pages are the agent's own mockups. The one added exposure is an agent
  that points it at an external URL through the egress proxy, which makes untrusted page content
  part of the agent's blast radius; that is the plan's call (local files and loopback only at first
  is cheap). `file://` pages can read anything the sandbox can read, which is again the agent's own
  reach.
- **/dev/shm does not matter.** Inside the sandbox, bwrap's `--dev /dev` mounts a RAM-sized tmpfs:
  `df -h /dev/shm` showed `tmpfs 31G` in the sandbox, whatever Docker's 64 MB `/dev/shm` is outside
  it. Raw `chrome-headless-shell` (which uses /dev/shm by default) ran fine without
  `--disable-dev-shm-usage`. Playwright always passes that flag, so its runs never touch /dev/shm;
  a `--shm` run of the script produced a byte-identical PNG (`cmp`).
- Chromium writes into HOME (`~/.config`, `~/.cache`) and `/tmp` only, and leaves no process behind
  after `browser.close()` (0 chrome processes).
- Stderr noise that is harmless: `dbus/bus.cc ... Failed to connect to the bus`, `Floss manager
service not available`, `drmGetDevices2() has not found any devices`, `Fontconfig error: Cannot
load default config file` (without the fonts config, section 7).

## 4. Driving it

Layout the toolchain folders took in the runs (all `--ro-bind`ed):

- `/toolchains/playwright-core/1.65.0` (the npm tarball unpacked with `tar -xzf --strip-components=1`,
  sha512 checked first)
- `/toolchains/chromium-headless-shell/158.0.8127.18` (the zip unpacked with `strip 1`)
- `/toolchains/fonts/1` (section 7)

**(a) playwright-core in the toolchain folder plus a tiny script, run by Bun: works.**
`.claude/spikes/screenshot/shot.mjs` imports `${PW_CORE}/index.mjs` by absolute path (a bare
`import 'playwright-core'` would need a `node_modules` next to the script, and Bun ignores
`NODE_PATH`), passes `executablePath`, `newPage({viewport})`, waits for `document.fonts.ready`,
`page.screenshot({path, fullPage})`. Under Bun 1.4.4 there was no compatibility problem: the browser
launched, the pipe transport worked, screenshots and `close()` worked, nothing hung. Output PNG
bytes were identical to the CLI's.

**(b) Bun directly: yes, Bun suffices.** The same script, `bun shot.mjs`. The image's `node`
(`/usr/local/bun-node-fallback-bin/node`) is a symlink to Bun, so `cli.js`'s `#!/usr/bin/env node`
shebang ran too (with that folder on PATH). No real Node was installed or tested; none is needed.

**(c) `playwright screenshot` CLI under Bun: works**, with one condition: the CLI cannot be given an
executable path, so Playwright must find the browser in its own cache layout. Without it:
`Error: Executable doesn't exist at /home/bun/.cache/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-linux64/chrome-headless-shell`.
Fix used: `PLAYWRIGHT_BROWSERS_PATH=/toolchains/pw-layout`, where `pw-layout/chromium_headless_shell-1254/`
holds `chrome-headless-shell-linux64/` (the unpacked zip, hardlinked in the spike) and an empty
`INSTALLATION_COMPLETE`. The cleanest form is to unpack the zip so the toolchain folder _is_ that
layout (`<install>/chromium_headless_shell-1254/chrome-headless-shell-linux64/...`, strip 0 plus a
member rename, or an extra top folder) and set `PLAYWRIGHT_BROWSERS_PATH=<install>` in the
definition's `environment`. A symlink pointing outside the bound folder would dangle in the sandbox.
`--browser chromium` resolves to headless-shell because the CLI runs headless. A relative file path
works as the URL (`mockup/index.html` became a `file://` URL).

**Recommendation: the CLI, run by Bun, with two variables set by the definition.** It is the vendor's
own entry point, needs no script to maintain, and the agent already knows it. The definition sets
`PLAYWRIGHT_BROWSERS_PATH` and `FONTCONFIG_FILE`. Exact commands (cwd is the project folder):

```sh
# full-page, 1440 wide
bun /toolchains/playwright-core/1.65.0/cli.js screenshot --browser chromium \
  --viewport-size=1440,900 --full-page mockup/index.html desktop.png

# full-page, phone width
bun /toolchains/playwright-core/1.65.0/cli.js screenshot --browser chromium \
  --viewport-size=400,800 --full-page mockup/index.html phone.png
```

`node /toolchains/playwright-core/1.65.0/cli.js ...` is the same, through the fallback shim, if the
prompt would rather say `node`. A `playwright` program on PATH needs a launcher, since the npm
package ships only `cli.js` (executable, `#!/usr/bin/env node`): the definition's `binDirs`
points at a folder, and `cli.js` is not in one by itself.

Why not the script: it can `await document.fonts.ready` (the CLI has only `--wait-for-timeout` and
`--wait-for-selector`; in this run the CLI's PNG was byte-for-byte the same size as the script's, so the
web font was loaded in time for a local file, but an `<img>` or font fetched later is not guaranteed).
If that matters for the feature, the toolchain can ship the script, or the agent's prompt block can
show `--wait-for-timeout=300`. Not measured: how the CLI behaves for slow pages.

## 5. Checksums and where the URLs are

- **URL list and version map:** inside the verified npm package. `package/browsers.json` maps
  `chromium-headless-shell` to `browserVersion` 158.0.8127.18 and `revision` 1254 (also `chromium`
  with the same pair, `firefox`, `webkit`, `ffmpeg`). The URL template is in `lib/coreBundle.js`
  (`DOWNLOAD_PATHS`, `cftUrl`): `https://cdn.playwright.dev/builds/cft/<browserVersion>/linux64/chrome-headless-shell-linux64.zip`.
  For debian12/13 and ubuntu22/24/26 x64 it is the same `linux64` file.
- **That URL is a redirect to Chrome for Testing.** `cdn.playwright.dev/builds/cft/...` answers `307`
  to `https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.18/linux64/chrome-headless-shell-linux64.zip`.
  The two URLs return the **same object** (identical ETag `81fc3770a05884455951fd97d780c0ba`,
  content-length 131,998,580), so "Playwright's build" and "Chrome for Testing's
  chrome-headless-shell" are one file at this version. Sizes therefore do not differ, and
  `playwright-core` drives CfT's binary because it is that binary. (Other CfT versions, e.g.
  Stable 157.0.8103.38, were not run; Playwright 1.65 is only tested against 158.) The hub needs
  `origins`: `cdn.playwright.dev` and `storage.googleapis.com`, or just the second if it downloads
  from CfT directly.
- **No sha256 for headless-shell exists.** Checked:
  - Playwright: its downloader (`downloadBrowserWithProgressBar`, `lib/coreBundle.js:34076`) compares
    only the `content-length`. `browsers.json` and the registry hold no hash.
  - Chrome for Testing: `last-known-good-versions-with-downloads.json` (10 KB) and
    `known-good-versions-with-downloads.json` (5.4 MB, 2,622 versions) hold only `{platform, url}`
    per download, no hashes; `.sha256`, `.sha1`, `.md5`, `.sig`, `.asc` next to the zip all 404.
  - Google Cloud Storage serves an **md5** and a **crc32c** for the object, in the `x-goog-hash`
    response headers and in the JSON API
    (`storage.googleapis.com/storage/v1/b/chrome-for-testing-public/o/158.0.8127.18%2Flinux64%2Fchrome-headless-shell-linux64.zip`
    answers `md5Hash: gfw3cKBYhEVZUf2X14DAug==`, `crc32c: W9pVIw==`, `size: 131998580`). The download I
    made hashed to exactly that md5, so it matches, and sha256 of it is
    `18352d22cb0cdf520cbff2ad8c41391f0e02a72886cb53b0fde4bdfc4bd075d6`. Bucket listing is
    anonymous-denied (401), so the JSON API is per object only.
- **npm package:** `dist.integrity` is `sha512-vNSKgH6YqtN7cdT/L334zo0a+YwkrpicyrHJlWWPIm/Q+Nn2SWInil01oT0mbu96U4GgoRtCYQD9CzJQgju+lA==`
  (and a sha1 `shasum`, registry ECDSA `signatures` and an npm provenance attestation). The tarball I
  downloaded hashed to exactly that value (checked in Bun with `CryptoHasher('sha512')`). That is a
  real vendor digest, sha512 not sha256, which `Archive.sha256` and its 64-hex regex cannot carry
  as written.
- **Alternatives, with what each costs:**
  1. **Pin a sha256 we compute ourselves**, per (Playwright version, Chromium version), in the
     definition's source, the way Services pins image digests. Integrity-on-first-download only, and
     it is what the toolchains spike recommended for every vendor. This fits the contract today.
  2. **Verify the GCS md5** from the object API as the "vendor checksum", a different host from the
     download (`storage.googleapis.com/storage/v1`) but the same Google bucket. It needs the contract
     widened to a digest kind, and md5 is collision-weak (fine against corruption, not against a
     hostile mirror; the origin is HTTPS to Google already).
  3. **Take the version from the npm package** (`browsers.json` is inside the sha512-verified
     tarball), so the only thing pinned by hand is one Playwright version's Chromium sha256.
     Whichever is chosen, the definition must say so in `release()`: "publishes no checksum" must not
     throw if a pinned one is used, since `checksumIn` throws `unverifiable` for anything else.
- **CfT versus Playwright's build:** same bytes today (above). CfT offers more versions (the
  known-good JSON lists every build back years) and is not tied to Playwright's release cadence;
  Playwright's pin is the version its protocol code was tested against. Pairing them (this
  playwright-core with its own browsers.json Chromium) is the safe default.

## 6. Output quality and time

Page: `.claude/spikes/screenshot/mockup/` (index.html, style.css, `Pacifico.woff2` web font beside it,
`hero.png` image, generic sans/mono/serif text, a 1,600 px tall block). Output in
`.claude/spikes/screenshot/out/`.

- `out/desktop.png`: 1440 x 2208 full page via `shot.mjs`. The Pacifico web font renders in the
  heading (from the page folder, over `file://`), the checker/gradient `<img>` renders with its radius
  and shadow, the cards show sans, monospace and serif text, and the `fi ffl ü é ñ — “quotes” € ✓`
  line renders. Rendering looked correct. A viewer would take the card text to be Arial/Courier/Times
  look-alikes (Liberation).
- `out/phone.png`: 400 x 2618 full page. The heading wraps to two lines, cards stack, text is
  readable.
- `out/cli-desktop.png`, `out/cli-phone.png`: the same pages from the `playwright screenshot` CLI,
  same byte sizes as the script's (90,488 and 71,978).
- `out/nofont.png`: the same page with no fonts config. **The web-font heading and image render; every
  generic-font text is blank** (cards, body line, tall-block caption). No tofu boxes. See section 7.
- The very first test (before `hero.png` existed) showed a broken-image icon: that was my missing
  file, not a sandbox problem; the file was added and the runs repeated.
- **Time**, inside the bwrap sandbox, wall clock for the whole `sandbox-run` (bwrap + relay + Bun +
  Chromium launch + load + screenshot + close). The host was shared, so two bands:
  - quieter host: first run in a fresh container 1.37 s (launch 998 ms), then 1.02 to 1.21 s warm
    (launch 0.81 to 0.90 s, page load 60 to 180 ms, screenshot 116 to 184 ms, close 21 to 28 ms)
  - busier host: first run 2.00 s (launch 1.39 s), then 1.86 to 2.06 s warm (launch 1.25 to 1.40 s)
  - the CLI: 1.4 to 1.6 s (quiet) and 1.83 to 1.99 s (busy)
    The "cold" penalty (a first launch of the 216 MB binary in a fresh container) was 0.1 to 0.2
    s over warm; the OS page cache of the host was not dropped, so a truly cold disk read is not
    measured. There is no daemon or warm browser; every call launches Chromium.

## 7. Fonts

- **With no fonts installed (the stock image), generic text does not render at all.** `/usr/share/fonts`
  does not exist in the image, and neither does fontconfig's config. Chromium prints
  `Fontconfig error: Cannot load default config file` and draws nothing for sans-serif, serif or
  monospace (`out/nofont.png`). Web fonts from the page still work. This is worse than tofu: an agent
  sees an empty card and may think its CSS is wrong.
- **Fonts can ride in a toolchain folder with `FONTCONFIG_FILE`: tested, works.** No font package and
  no fontconfig package in the image (`ldd` shows the binary links no `libfontconfig`, so it
  carries its own fontconfig client). Folder
  `/toolchains/fonts/1/` holds `fonts/*.ttf` (extracted from the Debian `.deb`s with `dpkg-deb -x`)
  and a `fonts.conf`:
  `<dir>/toolchains/fonts/1/fonts</dir>`, `<cachedir>/tmp/fontconfig-cache</cachedir>`, and three
  `<alias>`es mapping `sans-serif`, `serif` and `monospace` to Liberation Sans, Serif and Mono. The
  definition sets `FONTCONFIG_FILE=/toolchains/fonts/1/fonts.conf`, and the folder is bound
  read-only. The cache goes to the sandbox's writable `/tmp`. Everything in section 6 was rendered this way.
- **Minimum and sizes:** `fonts-liberation` 2.1.5-3: 12 `.ttf` files, 4.36 MB unpacked, 1.48 MB
  `.deb` (metric-compatible with Arial, Times and Courier, and the font Chrome's own `deb.deps` names).
  `fonts-dejavu-core` 2.37-8: 2.3 MB installed, 0.84 MB `.deb`; the folder with both, 4 DejaVu
  faces plus the 12 Liberation, is 6,566,408 bytes. `fonts-liberation` alone was not run
  without DejaVu, so which one supplied `✓` is not established; Liberation covers Latin, Greek and
  Cyrillic text, DejaVu is the usual symbol fallback.
- **Not covered, not tested:** emoji (`fonts-noto-color-emoji` is 11 MB installed) and CJK
  (`fonts-noto-cjk` is 91 MB; `fonts-noto-core` 42 MB). Mockups with those would show blanks.
- **In the image instead:** `fonts-liberation` plus its fontconfig config would add about 4.3 MB +
  0.5 MB (`fontconfig-config`) and be visible to every sandbox; apt on variant B is broken (section 2),
  so it was not built. Because the toolchain-folder route works and keeps the image untouched, it is
  the recommendation; the fonts ride with the definition as a second archive (fonts need a vendor
  source and checksum too, which is its own question: the Debian pool is hash-listed in `Packages`,
  a GitHub release of Liberation fonts has `SHA256SUMS`-style hashes; neither was fetched here).

## Design consequences for the plan

- **Image Dockerfile change, one apt layer:** the 18 named packages (which pull 28 in variant B,
  46 in A), or a stub approach; the plan picks one of the three in section 2. Needs `unzip` (387 KiB, +1 package) unless the
  installer carries its own extractor.
- **Installer change:** `Archive` assumes a tarball (`strip`, `member`, GNU tar). A zip archive
  kind is new. The spike's `unzip.ts` (central-directory reader, `inflateRawSync`, refuses absolute
  names, `..` and symlinks, keeps mode bits minus setuid/world-write, 287 files in 2.3 s) is the
  size of what it takes; `Bun.Archive` cannot (`ReadError`). Safety review for a zip is a separate
  item: the toolchains spike's hostile-tar checks do not cover zip.
- **Two-or-three archives in one definition:** playwright-core (tgz from the npm registry,
  host `registry.npmjs.org`), chromium-headless-shell (zip from `storage.googleapis.com`, redirected
  from `cdn.playwright.dev`), fonts. The `member`/`strip`/`drop` fields cover most of it; the layout
  `<install>/chromium_headless_shell-<rev>/chrome-headless-shell-linux64/` needs either an extra
  path field or the definition's `environment` pointing `PLAYWRIGHT_BROWSERS_PATH` at it.
- **Version pairing:** a "version" here is the pair (playwright-core version, its Chromium
  version), and `browsers.json` is the table from one to the other; the npm registry lookup
  (`registry.npmjs.org/playwright-core/latest`, `dist.integrity`) is the `versionSource`.
- **Environment the definition adds to the allowlist:** `PLAYWRIGHT_BROWSERS_PATH`, `FONTCONFIG_FILE`.
  For `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` nothing is needed since nothing installs at run time.
- **The agent's prompt block** (prompt.ts) would show the two commands in section 4, say that every
  call launches a browser (about 1 to 2 s), say that only files in the project and loopback are reachable,
  and that generic fonts are Liberation (Arial/Times/Courier look-alikes) with no emoji.
- **No egress needed** for local files. A page that loads external resources fails silently in
  the sandbox (no DNS); `--proxy-server` toward the relay's loopback port was not tried.
- **Not run:** a real Node, Firefox/WebKit (excluded), the `share_image` hand-off, a screenshot of a
  page that depends on JS framework builds, an external URL through the egress proxy, memory use under
  eight concurrent launches.

## Spike files

All in `.claude/spikes/screenshot/`, none of them product code:

- `Dockerfile.libs`, `Dockerfile.libs-nogallium`: the throwaway images (variants A and B)
- `dr.sh`: the one-off container runner (server `security_opt`)
- `sandbox-run.ts`, `unzip.ts`, `shot.mjs`: the sandbox harness, the zip extractor and the Playwright
  script; removed once the feature landed (`git show 1c03671:.claude/spikes/screenshot/<name>`),
  the extractor superseded by `server/modules/toolchains/zip.ts`
- `mkpng.py`: makes the mockup's `hero.png`
- `mockup/`: the test page (HTML, CSS, `Pacifico.woff2`, `hero.png`)
- `out/`: `desktop.png`, `phone.png`, `nofont.png`, `cli-desktop.png`, `cli-phone.png` (plus
  `shm.png`, identical to `desktop.png`)

## 8. The built toolchain: loopback dev server, and the end-to-end run

Run on 2026-11-09 in the `screenshot-spike` worktree's stack, on an image built from the Dockerfile
with the apt layer (variant A: 1,163,546,434 bytes before, 1,477,308,982 after, +313.8 MB; 388 MB
content against 309 MB). Playwright 1.65.0 was installed through the hub's API
(`POST /toolchains/playwright/versions/1.65.0/install`, real npm, Chrome for Testing and GitHub
downloads, 315,912,192 bytes on disk in about 9 s), and a sandbox was built from the hub's own
launch code (`launchLayout`, `toolchainsBlock`, `sandboxArgs`, `openEgress`) with the install bound
read-only at its own path.

- **A dev server the agent starts on loopback is reachable by the mounted browser.** `bun serve.ts &`
  (`Bun.serve` on 127.0.0.1:4173) in the sandbox, then `curl` and `playwright screenshot
http://127.0.0.1:4173/ dev.png` both got the page; the PNG shows it
  (`out/playwright-toolchain-dev-server.png`). The browser and the server share the sandbox's own
  network namespace, so nothing had to be opened.
- **The prompt's commands ran verbatim:** `playwright screenshot --browser chromium
--viewport-size=1440,900 --full-page mockup/index.html desktop.png` and the 400,800 one produced
  `out/playwright-toolchain-desktop.png` (1440 x 2208, 90,488 bytes, the same size as the spike's
  script and CLI runs) and `out/playwright-toolchain-phone.png`. The launcher finds the browser and
  the fonts from its own folder; the web font, the generic families and the check mark render.
- **The test runner works under Bun, with the egress proxy.** `bun add -d @playwright/test@1.65.0`
  (3 packages, 0.8 s) and `bun node_modules/@playwright/test/cli.js test` ran a spec against the dev
  server: 1 passed in 0.8 s, the runner's worker included, with `PLAYWRIGHT_BROWSERS_PATH` from the
  definition and no flag. `bun test` with `import { chromium } from
'/toolchains/playwright/1.65.0/core/index.mjs'` passed too. `node_modules/.bin/playwright test`
  needs a `node` on PATH: the hub's own PATH ends in the Bun-backed shim, this harness's did not.
- **No `INSTALLATION_COMPLETE` marker is needed**, and `fonts.conf` with `<dir prefix="relative">`
  finds the fonts from wherever the folder is mounted.

## Cleanup

- Removed the throwaway images `ai-hub-spike-shot:1` and `:2` and the volume `shotspike-tc`, which
  held every unpacked toolchain, the fonts and the `pw-layout` folder. No compose services were
  started, so nothing was in `docker compose` for `screenshot-spike-bbe2cf67`.
- Downloads (`hs.zip`, `pwcore.tgz`, the CfT JSON files) lived only in the session scratchpad and in the
  container volumes; none is in the worktree.
- Nothing under `server/`, `client/`, `shared/`, the real Dockerfile or `compose.yml` changed;
  `ai-hub:latest` was never retagged or rebuilt, and the `ai-hub` stack was not touched.
