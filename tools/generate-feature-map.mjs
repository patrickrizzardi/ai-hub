import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as prettier from 'prettier';

import { isRouteFile, readRoutes } from './feature-map-routes.mjs';

const ENTRY_FILES = ['client/src/main.tsx'];
const FEATURES_DIR = 'client/src/features';

const featureOf = (file) => {
  const [id, ...rest] = file.slice(FEATURES_DIR.length + 1).split('/');
  const isInside = file.startsWith(`${FEATURES_DIR}/`) && rest.length > 0;
  return isInside ? { id, ownedDir: `${FEATURES_DIR}/${id}` } : null;
};

const MAP_FILE = 'feature-map.json';
const SHELL_ID = 'app-shell';
const BASELINE_FILES = ['oxlint-suppressions.json', 'markdown-baseline.txt'];
const GIT_LIST_ARGUMENTS = ['ls-files', '--cached', '--others', '--exclude-standard', '-z'];
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const PARSED_FILE = /\.(?:[cm]?[jt]sx?|vue)$/;
const IMPORT = /\b(?:from\s*|import\s*(\()?\s*)(['"])([^'"]+)\2/g;
const PARAM_SEGMENT = /^:([A-Za-z0-9_]+)(\([^)]*\))?([?*+]?)$/;
const GLOB_CHARACTERS = /[*?[\]{}()!,\\]/;
const EXTENSIONS = ['', '.ts', '.tsx', '.mts', '.vue', '.js', '.mjs', '.json', '.css'];
const STALE_MESSAGE = [
  'feature-map.json is stale: the routes, the files a route reaches or the feature folders changed and the map was not regenerated.',
  'Fix the root cause: run the `feature-map` script and commit the regenerated feature-map.json.',
  'Do not hand-edit feature-map.json, add catch-all paths to it, or skip, disable or loosen this check: the map is what',
  "tells the hub which routes a PR's drive must visit, so a stale map hides unproven changes.",
].join('\n');

const listFiles = () =>
  execFileSync('git', GIT_LIST_ARGUMENTS, { encoding: 'utf8', maxBuffer: 2 ** 28 })
    .split('\0')
    .filter((file) => file !== '' && existsSync(file))
    .sort();

const readAliases = () => {
  const { rules } = JSON.parse(readFileSync('.oxlintrc.json', 'utf8'));
  const { paths } = rules['boundaries/module-boundaries'][1];
  return Object.entries(paths)
    .filter(([alias]) => alias.endsWith('/*'))
    .map(([alias, [target]]) => [alias.slice(0, -1), target.slice(2, -1)]);
};

const files = listFiles();
const fileSet = new Set(files);
const aliases = readAliases();
const isProduction = (file) => !TEST_FILE.test(file);

const baseOf = (specifier, fromFile) => {
  const alias = aliases.find(([prefix]) => specifier.startsWith(prefix));
  if (alias !== undefined) return `${alias[1]}${specifier.slice(alias[0].length)}`;
  if (!specifier.startsWith('.')) return null;
  return path.posix.join(path.posix.dirname(fromFile), specifier);
};

const resolveImport = (specifier, fromFile) => {
  const base = baseOf(specifier.split(/[?#]/)[0], fromFile);
  if (base === null) return undefined;
  const candidates = EXTENSIONS.flatMap((extension) => [
    `${base}${extension}`,
    `${base}/index${extension}`,
  ]);
  return candidates.find((candidate) => fileSet.has(candidate));
};

const importsOf = (file) => {
  const isInRouteFile = isRouteFile(file);
  return [...readFileSync(file, 'utf8').matchAll(IMPORT)]
    .filter((match) => !(isInRouteFile && match[1] !== undefined))
    .map((match) => match[3]);
};

const reach = (seeds) => {
  const reached = new Set();
  const pending = [...seeds];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (reached.has(file)) continue;
    reached.add(file);
    if (!PARSED_FILE.test(file)) continue;
    for (const specifier of importsOf(file)) {
      const target = resolveImport(specifier, file);
      const isOtherRouteFile =
        target !== undefined && isRouteFile(target) && !seeds.includes(target);
      if (target !== undefined && !isOtherRouteFile) pending.push(target);
    }
  }
  return reached;
};

const stemOf = (file) => `${path.posix.dirname(file)}/${path.posix.basename(file).split('.')[0]}`;

const withTests = (covered) => {
  const stems = new Set([...covered].filter(isProduction).map(stemOf));
  const tests = files.filter((file) => !isProduction(file) && stems.has(stemOf(file)));
  return new Set([...covered, ...tests]);
};

const ancestorDirectories = (file) => {
  const segments = path.posix.dirname(file).split('/');
  return segments
    .map((_, depth) => segments.slice(0, depth + 1).join('/'))
    .filter((directory) => directory !== '.');
};

const byDirectory = new Map();
for (const file of files.filter(isProduction)) {
  for (const directory of ancestorDirectories(file)) {
    if (!byDirectory.has(directory)) byDirectory.set(directory, []);
    byDirectory.get(directory).push(file);
  }
}

const plain = (name) => {
  if (GLOB_CHARACTERS.test(name)) {
    throw new Error(
      `${name} contains a glob character, so it cannot be written into a feature-map path. Rename it, or teach tools/generate-feature-map.mjs to escape it.`,
    );
  }
  return name;
};

const collapse = (covered) => {
  const whole = [...byDirectory]
    .filter(([, inDirectory]) => inDirectory.every((file) => covered.has(file)))
    .map(([directory]) => directory);
  const topmost = whole.filter(
    (directory) => !whole.some((other) => directory.startsWith(`${other}/`)),
  );
  const loose = [...covered].filter(
    (file) => !topmost.some((directory) => file.startsWith(`${directory}/`)),
  );
  const looseDirectories = [...new Set(loose.map((file) => path.posix.dirname(file)))];
  const looseGlobs = looseDirectories.map((directory) => {
    const names = loose
      .filter((file) => path.posix.dirname(file) === directory)
      .map((file) => plain(path.posix.basename(file)))
      .sort();
    const prefix = directory === '.' ? '' : `${plain(directory)}/`;
    return names.length === 1 ? `${prefix}${names[0]}` : `${prefix}{${names.join(',')}}`;
  });
  return [...topmost.map((directory) => `${plain(directory)}/**`), ...looseGlobs].sort();
};

const humanize = (id) => {
  const spaced = id.replaceAll('-', ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

const joinRoutePath = (parent, child) => {
  if (child.startsWith('/')) return child;
  if (child === '') return parent;
  return `${parent.replace(/\/$/, '')}/${child}`;
};

const patternsOf = (fullPath) => {
  let patterns = [[]];
  for (const segment of fullPath.split('/').filter((part) => part !== '')) {
    const param = PARAM_SEGMENT.exec(segment);
    const isRepeatable = param !== null && ['*', '+'].includes(param[3]);
    if (isRepeatable || (param === null && /[:()*+?]/.test(segment))) {
      throw new Error(
        `Unsupported route segment "${segment}" in "${fullPath}". The feature map handles literal segments and :param, with an optional (regex) and ? modifier. Teach tools/generate-feature-map.mjs this form; do not hand-edit feature-map.json.`,
      );
    }
    const part = param === null ? segment : `:${param[1]}`;
    const withPart = patterns.map((parts) => [...parts, part]);
    patterns = param?.[3] === '?' ? [...patterns, ...withPart] : withPart;
  }
  return patterns.map((parts) => `/${parts.join('/')}`);
};

const groupByFeature = (leaves) => {
  const features = new Map();
  for (const leaf of leaves) {
    const area = featureOf(leaf.viewFile);
    if (area === null) {
      throw new Error(
        `Route "${leaf.fullPath}" shows ${leaf.viewFile}, which sits in no feature folder (${FEATURES_DIR}/<feature>/). Move the view into one; do not hand-edit feature-map.json.`,
      );
    }
    const feature = features.get(area.id) ?? {
      routes: new Set(),
      ownedDirs: new Set(),
      seeds: new Set(),
    };
    for (const pattern of patternsOf(leaf.fullPath)) feature.routes.add(pattern);
    if (area.ownedDir !== null) feature.ownedDirs.add(area.ownedDir);
    for (const seed of leaf.seeds) feature.seeds.add(seed);
    features.set(area.id, feature);
  }
  return features;
};

const buildEntries = (features, sharedFiles) => {
  if (features.size === 0) return [];
  const isShared = new Set(sharedFiles);
  const coverage = [...features].map(([id, { routes, ownedDirs, seeds }]) => {
    const owned = files.filter((file) =>
      [...ownedDirs].some((directory) => file.startsWith(`${directory}/`)),
    );
    const reached = [...reach([...seeds]), ...owned].filter((file) => !isShared.has(file));
    const covered = withTests(new Set(reached));
    return { id, routes: [...routes].sort(), covered };
  });
  const entryFiles = ENTRY_FILES.filter((file) => fileSet.has(file));
  if (entryFiles.length === 0) {
    throw new Error(
      `None of ${ENTRY_FILES.join(', ')} exists. Fix ENTRY_FILES in tools/generate-feature-map.mjs.`,
    );
  }
  const ownedByFeatures = new Set(coverage.flatMap(({ covered }) => [...covered]));
  const shellSeeds = [...entryFiles, ...sharedFiles];
  const shellFiles = [...reach(shellSeeds)].filter((file) => !ownedByFeatures.has(file));
  const shellCovered = withTests(new Set(shellFiles));
  for (const file of ownedByFeatures) shellCovered.delete(file);
  const allRoutes = [...new Set(coverage.flatMap(({ routes }) => routes))].sort();
  const derivedFiles = [MAP_FILE, ...BASELINE_FILES.filter((file) => fileSet.has(file))];
  const toEntry = (id, routes, paths) => ({ id, title: humanize(id), routes, paths: paths.sort() });
  return [
    ...coverage.map(({ id, routes, covered }) => toEntry(id, routes, collapse(covered))),
    toEntry(SHELL_ID, allRoutes, [...collapse(shellCovered), ...derivedFiles]),
  ].sort((entryA, entryB) => (entryA.id < entryB.id ? -1 : 1));
};

const linesOnlyIn = (side, other) => {
  const otherLines = new Set(other.split('\n'));
  const lines = side.split('\n').filter((line) => !otherLines.has(line));
  return lines.slice(0, 40).join('\n') || '  (nothing)';
};

const run = async () => {
  const { leaves, sharedFiles } = await readRoutes({
    files,
    fileSet,
    resolveImport,
    joinRoutePath,
    isProduction,
  });
  const entries = buildEntries(groupByFeature(leaves), sharedFiles);
  const mapPath = path.resolve(MAP_FILE);
  const text = await prettier.format(`${JSON.stringify(entries, null, 2)}\n`, {
    ...(await prettier.resolveConfig(mapPath)),
    filepath: mapPath,
  });
  if (!process.argv.includes('--check')) {
    writeFileSync(MAP_FILE, text);
    console.log(`wrote ${MAP_FILE}: ${entries.length} entries`);
    return 0;
  }
  const committed = existsSync(MAP_FILE) ? readFileSync(MAP_FILE, 'utf8') : '';
  if (committed === text) {
    console.log(`${MAP_FILE} is up to date (${entries.length} entries).`);
    return 0;
  }
  console.error(STALE_MESSAGE);
  console.error(`\nIn ${MAP_FILE} but not generated now:\n${linesOnlyIn(committed, text)}`);
  console.error(`\nGenerated now but missing from ${MAP_FILE}:\n${linesOnlyIn(text, committed)}`);
  return 1;
};

try {
  process.exit(await run());
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
