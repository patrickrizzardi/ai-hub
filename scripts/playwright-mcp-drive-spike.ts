import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const requiredEnv = (name: string): string => {
  const value = Bun.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

const playwrightMcpCli = requiredEnv('PLAYWRIGHT_MCP_CLI');
const chromiumExecutable = requiredEnv('CHROMIUM_EXECUTABLE');
const outputDir = requiredEnv('OUTPUT_DIR');
const hubOrigin = requiredEnv('HUB_ORIGIN');
const signInEmail = requiredEnv('HUB_EMAIL');
const signInPassword = requiredEnv('HUB_PASSWORD');
const driveSeconds = Number(Bun.env['DRIVE_SECONDS'] ?? '60');

const mcpConfigPath = join(outputDir, 'playwright-mcp-config.json');
writeFileSync(
  mcpConfigPath,
  JSON.stringify({
    browser: {
      isolated: true,
      launchOptions: {
        headless: true,
        executablePath: chromiumExecutable,
        args: ['--no-sandbox'],
      },
      contextOptions: {
        viewport: { width: 1280, height: 800 },
        recordVideo: { dir: outputDir, size: { width: 1280, height: 800 } },
      },
    },
    outputDir,
  }),
);

const client = new Client({ name: 'playwright-mcp-drive-spike', version: '0.0.0' });
await client.connect(
  new StdioClientTransport({
    command: playwrightMcpCli,
    args: ['--config', mcpConfigPath],
    cwd: outputDir,
    stderr: 'inherit',
  }),
);

const callTool = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.map((block) => block.text ?? `[${block.type}]`).join('\n');
  if (result.isError === true) throw new Error(`${name} failed: ${text}`);
  return text;
};

const startedAt = Date.now();
await callTool('browser_navigate', { url: `${hubOrigin}/` });
const signInSnapshot = await callTool('browser_snapshot');
if (!signInSnapshot.includes('button "Sign in"')) {
  throw new Error('the sign-in page snapshot has no "Sign in" button');
}
await callTool('browser_fill_form', {
  fields: [
    {
      name: 'Email',
      type: 'textbox',
      target: "getByRole('textbox', { name: 'Email' })",
      value: signInEmail,
    },
    {
      name: 'Password',
      type: 'textbox',
      target: "getByRole('textbox', { name: 'Password' })",
      value: signInPassword,
    },
  ],
});
await callTool('browser_click', {
  element: 'Sign in button',
  target: "getByRole('button', { name: 'Sign in' })",
});
for (const section of ['board', 'sessions', 'projects', 'settings']) {
  await callTool('browser_navigate', { url: `${hubOrigin}/${section}` });
  await callTool('browser_wait_for', { time: 4 });
  await callTool('browser_take_screenshot', { filename: join(outputDir, `${section}.png`) });
}
const remainingSeconds = driveSeconds - (Date.now() - startedAt) / 1000;
if (remainingSeconds > 0) await callTool('browser_wait_for', { time: Math.ceil(remainingSeconds) });
await callTool('browser_close');
await client.close();
console.log(`drove for ${((Date.now() - startedAt) / 1000).toFixed(1)} s, files in ${outputDir}`);
