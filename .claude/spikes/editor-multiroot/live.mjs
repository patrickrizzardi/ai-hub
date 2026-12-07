import { chromium } from '/toolchains/playwright/1.65.0/core/index.mjs';
import { spawn, execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
rmSync('/tmp/run/udL', { recursive: true, force: true }); mkdirSync('/tmp/run/udL');
const ws = '/tmp/run/ws-live.code-workspace';
const base = JSON.parse(readFileSync('/tmp/run/ws.code-workspace', 'utf8'));
const write = (extra) => writeFileSync(ws, JSON.stringify({ ...base, folders: [...base.folders, ...extra] }, null, 1));
write([]);
const child = spawn('/tmp/ovs/node', ['/tmp/ovs/out/server-main.js', '--host', '127.0.0.1', '--port', '3998', '--without-connection-token', '--server-base-path', '/LL', '--default-workspace', ws, '--extensions-dir', '/tmp/run/ext', '--user-data-dir', '/tmp/run/udL', '--disable-workspace-trust', '--telemetry-level', 'off'], { stdio: 'ignore', detached: true });
for (;;) { try { if ((await fetch('http://127.0.0.1:3998/LL/')).status === 200) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 2400 } })).newPage();
let navs = 0; page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
await page.goto('http://127.0.0.1:3998/LL/');
await page.waitForSelector('.explorer-folders-view .monaco-list-row', { timeout: 60000 });
await page.waitForTimeout(2500);
const roots = () => page.$$eval('.explorer-folders-view .monaco-list-row', (e) => e.filter((x) => x.getAttribute('aria-level') === '1').map((x) => x.getAttribute('aria-label')));
const scm = async () => { await page.keyboard.press('Control+Shift+g'); await page.waitForTimeout(5000); return page.$$eval('.scm-view .monaco-list-row', (e) => e.filter((x) => /Git$/.test(x.getAttribute('aria-label') ?? '')).map((x) => x.getAttribute('aria-label'))); };
// open a tab first to see if it survives the folder change
await page.keyboard.press('Control+p'); await page.keyboard.type('/tmp/fx/wt-owner/long.txt'); await page.waitForTimeout(900); await page.keyboard.press('Enter'); await page.waitForTimeout(1200);
console.log('roots before', JSON.stringify(await roots()), 'navs', navs);
// a worktree created AFTER launch
execSync('git -C /tmp/fx/repos/1.git worktree add -q -b br-late /tmp/fx/wt-late main && echo late > /tmp/fx/wt-late/late.txt');
write([{ name: 'late', path: '/tmp/fx/wt-late' }]);
await page.waitForTimeout(4000);
console.log('roots after ADD to workspace file (no relaunch, no page reload)', JSON.stringify(await roots()), 'navs', navs);
console.log('tabs', JSON.stringify(await page.$$eval('.tabs-container .tab', (e) => e.map((x) => x.getAttribute('aria-label')))));
console.log('scm repos', JSON.stringify(await scm()));
await page.screenshot({ path: '/tmp/run/shots/live-add.png' });
// remove it
write([]);
execSync('git -C /tmp/fx/repos/1.git worktree remove --force /tmp/fx/wt-late');
await page.waitForTimeout(4000);
await page.keyboard.press('Control+Shift+e'); await page.waitForTimeout(800);
console.log('roots after REMOVE', JSON.stringify(await roots()), 'navs', navs);
console.log('scm repos after remove', JSON.stringify(await scm()));
await page.screenshot({ path: '/tmp/run/shots/live-remove.png' });
await browser.close(); try { process.kill(-child.pid, 'SIGKILL'); } catch {}
