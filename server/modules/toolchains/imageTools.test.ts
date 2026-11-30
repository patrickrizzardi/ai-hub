import { describe, expect, test } from 'bun:test';
import { readImageTools } from './imageTools';
import type { RunCommand } from './imageTools';

const OUTPUT: Record<string, string> = {
  bun: '1.4.4\n',
  git: 'git version 2.47.3\n',
  curl: 'curl 8.14.1 (x86_64-pc-linux-gnu) libcurl/8.14.1 OpenSSL/3.5.7\nRelease-Date: 2025-06-04\n',
  magick:
    'Version: ImageMagick 7.1.1-43 Q16 x86_64 22550 https://imagemagick.org\nCopyright: (C) 1999 ImageMagick Studio LLC\n',
};

describe('the image tools read', () => {
  // Medium tier. Bug caught: a version typed in the client that outlives the image's own (the
  // Toolchains page naming versions the image no longer has); a tool that cannot be read shown as
  // a made-up version instead of an error the page can say.
  test('takes each version from the tool and reports one it cannot read as an error', async () => {
    const answered: RunCommand = async (command) => OUTPUT[command] ?? '';
    expect(await readImageTools(answered)).toEqual([
      { tool: 'bun', label: 'Bun', version: '1.4.4', error: null },
      { tool: 'git', label: 'git', version: '2.47.3', error: null },
      { tool: 'curl', label: 'curl', version: '8.14.1', error: null },
      { tool: 'magick', label: 'ImageMagick', version: '7.1.1-43', error: null },
    ]);

    const broken: RunCommand = async (command) => {
      if (command === 'magick') throw new Error('spawn magick ENOENT');
      if (command === 'curl') return 'a curl that prints something else\n';
      return OUTPUT[command] ?? '';
    };
    const read = await readImageTools(broken);
    expect(read.map(({ tool, version }) => [tool, version])).toEqual([
      ['bun', '1.4.4'],
      ['git', '2.47.3'],
      ['curl', null],
      ['magick', null],
    ]);
    expect(read[2]?.error).toContain('printed no version');
    expect(read[3]?.error).toContain('ENOENT');
  });
});
