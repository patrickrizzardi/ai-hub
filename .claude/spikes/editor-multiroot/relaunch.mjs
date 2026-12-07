// usage: bun relaunch.mjs <variant: same|moved>
import { chromium } from '/toolchains/playwright/1.65.0/core/index.mjs';
import { spawn, execSync } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';
const variant = process.argv[2];
const PORT = 3999;
const startServer = (launchId, ud, ws) => {
  mkdirSync(ud, { recursive: true });
  const t = Date.now();
  const child = spawn('/tmp/ovs/node', ['/tmp/ovs/out/server-main.js', '--host', '127.0.0.1', '--port', String(PORT), '--without-connection-token',
    '--server-base-path', `/${launchId}`, '--default-workspace', ws, '--extensions-dir', '/tmp/run/ext', '--user-data-dir', ud,
    '--disable-workspace-trust', '--telemetry-level', 'off', '--reconnection-grace-time', '300'], { stdio: 'ignore', detached: true });
  return new Promise(async (resolve) => {
    for (;;) {
      try { const r = await fetch(`http://127.0.0.1:${PORT}/${launchId}/`); if (r.status === 200) break; } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
    current = child; resolve({ child, readyMs: Date.now() - t });
  });
};
let current = null;
const killAll = () => { if (current) { try { process.kill(-current.pid, 'SIGKILL'); } catch {} } };
killAll(); await new Promise((r) => setTimeout(r, 1500));
rmSync('/tmp/run/profile', { recursive: true, force: true }); rmSync('/tmp/run/udA', { recursive: true, force: true }); rmSync('/tmp/run/udB', { recursive: true, force: true });
const ws1 = '/tmp/run/ws.code-workspace';
const ws2 = variant === 'same' ? ws1 : '/tmp/run/ws-b.code-workspace';
let s = await startServer('L1', '/tmp/run/udA', ws1);
console.log('launch#1 server ready ms', s.readyMs);
const ctx = await chromium.launchPersistentContext('/tmp/run/profile', { headless: true, args: ['--no-sandbox'], viewport: { width: 1440, height: 900 } });
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(`http://127.0.0.1:${PORT}/L1/`);
await page.waitForSelector('.explorer-folders-view .monaco-list-row', { timeout: 60000 });
await page.waitForTimeout(2500);
const open = async (p) => { await page.keyboard.press('Control+p'); await page.keyboard.type(p); await page.waitForTimeout(900); await page.keyboard.press('Enter'); await page.waitForTimeout(1200); };
await open('/tmp/fx/wt-owner/README.md');
await open('/tmp/fx/wt-agentA/untracked.txt');
await open('/tmp/fx/wt-owner/long.txt');
// scroll: go to line 250 and put cursor there
await page.keyboard.press('Control+g'); await page.keyboard.type('250\n'); await page.waitForTimeout(500);
await page.mouse.wheel(0, 300); await page.waitForTimeout(500);
const scrollOf = () => page.$$eval('.monaco-editor .view-line', (e) => e.length ? e[0].textContent : null);
const firstLineBefore = await scrollOf();
// unsaved buffer in README
await open('/tmp/fx/wt-owner/README.md');
await page.click('.monaco-editor .view-lines'); await page.keyboard.press('Control+End'); await page.keyboard.type('UNSAVED-BUFFER');
// terminal with state
await page.keyboard.press('Control+`'); await page.waitForTimeout(3000);
await page.keyboard.type('export RELAUNCH_MARK=alive; cd /tmp/fx/wt-agentA; echo marker-$RELAUNCH_MARK\n'); await page.waitForTimeout(1500);
// back to long.txt tab so the active editor is long.txt
await open('/tmp/fx/wt-owner/long.txt'); await page.waitForTimeout(2500);
const tabsOf = () => page.$$eval('.tabs-container .tab', (e) => e.map((x) => x.getAttribute('aria-label') + (x.classList.contains('dirty') ? '*' : '') + (x.classList.contains('active') ? '[active]' : '')));
const before = { tabs: await tabsOf(), firstLine: firstLineBefore, terminals: await page.$$eval('.terminal-tabs-entry, .tabs-list .terminal-tabs-entry', (e) => e.length) };
console.log('BEFORE', JSON.stringify(before));
await page.screenshot({ path: `/tmp/run/shots/relaunch-${variant}-before.png` });
// RELAUNCH: kill the server under the open page, start new launch id + fresh user-data
const tKill = Date.now();
killAll(); await new Promise((r) => setTimeout(r, 1200));
const reconnectUi = await page.$$eval('.monaco-workbench .notification-toast, .monaco-dialog-box, .reconnection', (e) => e.map((x) => x.textContent.slice(0, 80)));
console.log('page state right after kill (notifications/dialogs):', JSON.stringify(reconnectUi));
s = await startServer('L2', '/tmp/run/udB', ws2);
console.log('launch#2 server ready ms (from start)', s.readyMs);
const tNav = Date.now();
await page.goto(`http://127.0.0.1:${PORT}/L2/`);
await page.waitForSelector('.explorer-folders-view .monaco-list-row', { timeout: 60000 });
const tExplorer = Date.now() - tNav;
// usable = an editor tab is open with text visible
let tUsable = null;
try { await page.waitForSelector('.monaco-editor .view-line', { timeout: 15000 }); tUsable = Date.now() - tNav; } catch {}
await page.waitForTimeout(4000);
const after = { tabs: await tabsOf(), firstLine: await scrollOf(), terminalRows: await page.$$eval('.terminal-tabs-entry', (e) => e.length) };
console.log('AFTER', JSON.stringify(after));
console.log(`TIMING: browser navigate->explorer ${tExplorer}ms, ->first editor text ${tUsable}ms; kill->new server ready ${s.readyMs}ms (+1200ms kill wait); total kill->usable ~ ${Date.now() - tKill - 4000}ms`);
await page.screenshot({ path: `/tmp/run/shots/relaunch-${variant}-after.png` });
// does the unsaved buffer survive? open README
await open('/tmp/fx/wt-owner/README.md'); await page.waitForTimeout(1000);
console.log('README text after:', JSON.stringify(await page.$eval('.monaco-editor .view-lines', (e) => e.textContent)));
await page.keyboard.press('F1'); await page.keyboard.type('Terminal: Focus Terminal'); await page.waitForTimeout(700); await page.keyboard.press('Enter'); await page.waitForTimeout(1500);
await page.keyboard.type('echo "mark=[$RELAUNCH_MARK] pwd=$PWD" > /tmp/run/term-after.txt\n'); await page.waitForTimeout(1500);
console.log('terminal after:', (await import('node:fs')).readFileSync('/tmp/run/term-after.txt','utf8').trim());
console.log('terminal DOM text:', JSON.stringify((await page.$$eval('.xterm-rows', (e) => e.map((x) => x.textContent.slice(0, 200))))));
await ctx.close(); killAll();
