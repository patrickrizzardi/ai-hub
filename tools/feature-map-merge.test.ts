import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const GENERATOR_PATH = join(import.meta.dir, 'generate-feature-map.mjs');
const LIB_FILES = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];

const page = (libFiles: Array<string>): string =>
  `${libFiles.map((name) => `import '@/lib/${name}';`).join('\n')}\nexport const Page = () => null;\n`;

const initialFiles = (): Record<string, string> => ({
  '.oxlintrc.json': JSON.stringify({
    rules: { 'boundaries/module-boundaries': ['error', { paths: { '@/*': ['./client/src/*'] } }] },
  }),
  'client/src/main.tsx': '',
  'client/src/features/auth/routes.tsx': 'export const withSignIn = 1;\n',
  'client/src/app/router.tsx': [
    "import { createBrowserRouter } from 'react-router';",
    "import { HomePage } from '@/features/home/HomePage';",
    "import { AboutPage } from '@/features/about/AboutPage';",
    "export const router = createBrowserRouter([{ path: 'home', element: <HomePage /> }, { path: 'about', element: <AboutPage /> }]);",
    '',
  ].join('\n'),
  'client/src/features/home/HomePage.tsx': page(LIB_FILES).replace('Page =', 'HomePage ='),
  'client/src/features/about/AboutPage.tsx': 'export const AboutPage = () => null;\n',
  'client/src/lib/neverImported.ts': 'export {};\n',
  ...Object.fromEntries(LIB_FILES.map((name) => [`client/src/lib/${name}.ts`, 'export {};\n'])),
});

const run = (directory: string, command: Array<string>) => {
  const result = Bun.spawnSync(command, { cwd: directory });
  return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}` };
};

const git = (directory: string, ...gitArguments: Array<string>) =>
  run(directory, [
    'git',
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.invalid',
    ...gitArguments,
  ]);

const writeFiles = (directory: string, files: Record<string, string>): void => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), text);
  }
};

const regenerate = (directory: string) => run(directory, ['bun', GENERATOR_PATH]);

const commitLibFile = (directory: string, branch: string, after: string, added: string): void => {
  git(directory, 'checkout', '-q', '-b', branch, 'main');
  const importLine = `import '@/lib/${after}';`;
  const homePage = join(directory, 'client/src/features/home/HomePage.tsx');
  writeFileSync(
    homePage,
    readFileSync(homePage, 'utf8').replace(importLine, `${importLine}\nimport '@/lib/${added}';`),
  );
  writeFiles(directory, { [`client/src/lib/${added}.ts`]: 'export {};\n' });
  regenerate(directory);
  git(directory, 'add', '.');
  git(directory, 'commit', '-q', '-m', `add ${added}`);
};

describe('feature-map.json merges', () => {
  test('High: two PRs adding different files to one feature folder merge without a map conflict', () => {
    const directory = mkdtempSync(join(tmpdir(), 'feature-map-merge-'));
    try {
      writeFiles(directory, initialFiles());
      git(directory, 'init', '-q', '-b', 'main');
      expect(regenerate(directory).exitCode).toBe(0);
      git(directory, 'add', '.');
      git(directory, 'commit', '-q', '-m', 'base');
      commitLibFile(directory, 'first', 'alpha', 'alphaTwo');
      commitLibFile(directory, 'second', 'delta', 'deltaTwo');
      git(directory, 'checkout', '-q', 'first');

      const merge = git(directory, 'merge', '--no-edit', 'second');
      expect(merge.exitCode).toBe(0);
      const check = run(directory, ['bun', GENERATOR_PATH, '--check']);
      expect(check.output).toContain('up to date');
      expect(check.exitCode).toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
