import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { resolveConfig } from 'prettier';
import { HUB_PRETTIER_OPTIONS } from './repoFormat';

// Bug caught: the hub's own style for a repository with no Prettier config drifting from the
// `.prettierrc` the hub itself is checked against (Chief's single-quote standard changing in one
// place only).
test('the options for a repository with no config are the hub’s own .prettierrc, without plugins', async () => {
  const hubRoot = join(import.meta.dir, '..', '..', '..');
  const own = await resolveConfig(join(hubRoot, 'x.md'), { useCache: false });
  const { plugins: _plugins, tailwindStylesheet: _stylesheet, ...withoutPlugins } = own ?? {};
  expect(HUB_PRETTIER_OPTIONS).toEqual(withoutPlugins);
});
