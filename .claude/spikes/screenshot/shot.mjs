// Spike: the tiny script an agent (or a wrapper on PATH) would run. Works under Bun and Node.
//   <runtime> shot.mjs <file-or-url> <out.png> [width=1440] [height=900] [--full] [--shm]
// PW_CORE  = folder of the read-only playwright-core install
// CHROME   = chrome-headless-shell binary
// --shm    = do NOT pass --disable-dev-shm-usage (the default here passes it)
const { pathToFileURL } = await import('node:url');
const { resolve } = await import('node:path');
const t0 = performance.now();
const core = process.env.PW_CORE ?? '/toolchains/playwright-core/1.65.0';
const { chromium } = await import(`${core}/index.mjs`);
const [target, out, w = '1440', h = '900', ...flags] = process.argv.slice(2);
const url = /^[a-z]+:/.test(target) ? target : pathToFileURL(resolve(target)).href;
const args = ['--no-sandbox', '--disable-gpu'];
if (!flags.includes('--shm')) args.push('--disable-dev-shm-usage');
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/toolchains/chromium-headless-shell/158.0.8127.18/chrome-headless-shell',
  args,
});
const t1 = performance.now();
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
await page.goto(url, { waitUntil: 'load' });
await page.evaluate(() => document.fonts.ready);
const t2 = performance.now();
await page.screenshot({ path: out, fullPage: flags.includes('--full') });
const t3 = performance.now();
await browser.close();
const t4 = performance.now();
console.log(
  JSON.stringify({
    runtime: typeof Bun === 'undefined' ? `node ${process.version}` : `bun ${Bun.version}`,
    out, launchMs: Math.round(t1 - t0), loadMs: Math.round(t2 - t1), shotMs: Math.round(t3 - t2),
    closeMs: Math.round(t4 - t3), totalMs: Math.round(t4 - t0),
  }),
);
