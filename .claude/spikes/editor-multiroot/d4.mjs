import { chromium } from '/toolchains/playwright/1.65.0/core/index.mjs';
import { readFileSync, existsSync, statSync } from 'node:fs';
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto('http://127.0.0.1:3999/L1/');
await page.waitForSelector('.explorer-folders-view .monaco-list-row', { timeout: 60000 });
await page.waitForTimeout(2500);
const open = async (p) => { await page.keyboard.press('Control+p'); await page.keyboard.type(p); await page.waitForTimeout(1000); await page.keyboard.press('Enter'); await page.waitForTimeout(1500); };
const disk = (f) => JSON.stringify(readFileSync('/tmp/fx/' + f, 'utf8'));
// (a) Overwrite on the permission-readonly file
await open('/tmp/fx/wt-agentB/README.md');
await page.click('.monaco-editor .view-lines'); await page.keyboard.press('Control+End'); await page.keyboard.type('EDIT-overwrite');
await page.keyboard.press('Control+s'); await page.waitForTimeout(1200);
await page.click('text=Overwrite', { timeout: 3000 });
await page.waitForTimeout(1500);
console.log('(a) after Overwrite: disk=', disk('wt-agentB/README.md'), 'mode=', (statSync('/tmp/fx/wt-agentB/README.md').mode & 0o777).toString(8));
// (d) readonlyInclude file: "Set Active Editor Writeable in Session"
await open('/tmp/fx/wt-agentA/untracked.txt');
await page.keyboard.press('F1'); await page.keyboard.type('Set Active Editor Writeable in Session'); await page.waitForTimeout(800);
console.log('(d) palette:', JSON.stringify(await page.$$eval('.quick-input-list .monaco-list-row', (e) => e.map((x) => x.getAttribute('aria-label')))));
await page.keyboard.press('Enter'); await page.waitForTimeout(800);
await page.click('.monaco-editor .view-lines'); await page.keyboard.press('Control+End'); await page.keyboard.type('EDIT-session-writeable');
await page.keyboard.press('Control+s'); await page.waitForTimeout(1500);
console.log('(d) after session-writeable save: disk=', disk('wt-agentA/untracked.txt'));
await page.keyboard.press('Control+w'); await page.waitForTimeout(300);
// (c) explorer create in a readonlyInclude folder: File: New File via palette targets explorer selection; use fs via explorer click
await page.click('text=agentA >> nth=0'); await page.waitForTimeout(300);
await page.keyboard.press('F1'); await page.keyboard.type('File: New Untitled'); // placeholder no-op
await page.keyboard.press('Escape');
// terminal bypass
await page.keyboard.press('Control+`'); await page.waitForTimeout(3500);
await page.keyboard.type('cd /tmp/fx/wt-agentA && echo TERM-A >> untracked.txt && echo TERM-A-created > created-by-term.txt && rm -f README.md && pwd && ls\n');
await page.waitForTimeout(2500);
await page.screenshot({ path: '/tmp/run/shots/q3-term.png' });
console.log('(b) terminal: agentA untracked=', disk('wt-agentA/untracked.txt'), 'created=', existsSync('/tmp/fx/wt-agentA/created-by-term.txt'), 'README exists=', existsSync('/tmp/fx/wt-agentA/README.md'));
await browser.close();
