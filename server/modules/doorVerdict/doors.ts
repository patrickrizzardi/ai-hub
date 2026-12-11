/*
 * The one-way doors: the changes Chief reviews himself because they are hard to reverse. This list
 * and the check-definition doors a project declares (checkDefinitionDoors.ts) are the only places a
 * door is defined; the verdict (decide.ts) asks about every changed file and every label of a pull
 * request.
 *
 * A door matches by
 *  - `globs`: Bun.Glob patterns on the repository-relative path, lower-cased on both sides;
 *  - `words`: whole words of the path. The path is split into words at every non-alphanumeric
 *    character and every camelCase step (`StripeWebhook.ts` is stripe, webhook, ts), and a trailing
 *    plural `s` is ignored on both sides, so `payments/` matches `payment` and `authors.md` does not
 *    match `auth`;
 *  - `labels`: a pull request label, compared whole and case-insensitively.
 *
 * Deletions: a removed file (a rename's old path included) counts only when it is on a door path
 * above, or is a data, seed, fixture or backup file (DELETION_DATA_*), or the pull request is
 * labelled for it. A deleted source file is undone by a revert; lost data is not.
 */

export interface Door {
  name: string;
  globs: ReadonlyArray<string>;
  words: ReadonlyArray<string>;
  labels: ReadonlyArray<string>;
}

export const DOORS: ReadonlyArray<Door> = [
  {
    name: 'migrations',
    globs: [
      '**/migrations/**',
      '**/migration/**',
      '**/migrate/**',
      '**/db/migrate/**',
      '**/drizzle/**',
      '**/*.sql',
      '**/schema.prisma',
    ],
    words: ['migration', 'migrate'],
    labels: ['migration', 'migrations', 'database'],
  },
  {
    name: 'money',
    globs: [],
    words: [
      'payment',
      'billing',
      'stripe',
      'paypal',
      'payout',
      'wallet',
      'invoice',
      'checkout',
      'subscription',
      'ledger',
      'pricing',
      'money',
      'refund',
      'purchase',
      'economy',
      'currency',
      'cents',
    ],
    labels: ['money', 'payments', 'billing'],
  },
  {
    name: 'auth',
    globs: [],
    words: [
      'auth',
      'authn',
      'authentication',
      'oauth',
      'login',
      'logout',
      'signin',
      'signup',
      'password',
      'credential',
      'jwt',
      'csrf',
      'mfa',
      'totp',
      'passkey',
      'secret',
      'apikey',
    ],
    labels: ['auth', 'security'],
  },
  {
    name: 'permissions',
    globs: [],
    words: [
      'permission',
      'authz',
      'authorization',
      'authorisation',
      'rbac',
      'acl',
      'role',
      'policy',
      'grant',
      'privilege',
    ],
    labels: ['permissions', 'permission'],
  },
  {
    name: 'infra',
    globs: [
      '**/dockerfile*',
      '**/*.dockerfile',
      '**/docker-compose*',
      '**/compose*.yml',
      '**/compose*.yaml',
      '.github/workflows/**',
      '.github/actions/**',
      '.github/codeowners',
      '**/codeowners',
      '**/dependabot.yml',
      '**/.gitlab-ci.yml',
      '.circleci/**',
      '.buildkite/**',
      '**/azure-pipelines*.yml',
      '**/azure-pipelines*.yaml',
      '**/jenkinsfile*',
      '**/.travis.yml',
      '**/.drone.yml',
      '**/bitbucket-pipelines.yml',
      '**/cloudbuild.yaml',
      '**/cloudbuild.yml',
      '**/*.tf',
      '**/*.tfvars',
      '**/.env',
      '**/.env.*',
      '**/seccomp.json',
      '**/vercel.json',
      '**/wrangler.toml',
      '**/fly.toml',
      '**/caddyfile*',
      '**/nginx.conf',
    ],
    words: [
      'terraform',
      'kubernetes',
      'k8s',
      'helm',
      'nginx',
      'ansible',
      'infra',
      'deploy',
      'deployment',
    ],
    labels: ['infra', 'infrastructure', 'deploy', 'ci'],
  },
  {
    name: 'secrets',
    globs: [
      '**/*.env',
      '**/.envrc',
      '**/*.pem',
      '**/*.key',
      '**/*.p12',
      '**/*.pfx',
      '**/*.jks',
      '**/*.keystore',
      '**/id_rsa*',
      '**/id_ed25519*',
      '**/authorized_keys',
      '.ssh/**',
      '**/.npmrc',
      '**/.pypirc',
      '**/.netrc',
      '**/.htpasswd',
      '**/.sops.yaml',
      '**/.sops.yml',
      '**/*.sops.*',
      '**/.gitleaks.toml',
    ],
    words: ['iam'],
    labels: ['secrets', 'secret'],
  },
  {
    name: 'release',
    globs: [
      '**/.releaserc',
      '**/.releaserc.*',
      '**/release.config.*',
      '**/.changeset/config.json',
      '**/lerna.json',
      '**/release-please-config.json',
      '**/.release-please-manifest.json',
      '**/.goreleaser.y*ml',
      '**/goreleaser.y*ml',
      '**/release/**',
      '**/release.{toml,yml,yaml,json}',
      '**/dist-workspace.toml',
      '**/.versionrc*',
      '**/.bumpversion.*',
      '**/.cz.{toml,json}',
      '**/scripts/{release,publish}*',
    ],
    words: [],
    labels: ['release', 'publish'],
  },
  {
    name: 'marketing',
    globs: ['marketing/**'],
    words: [],
    labels: [],
  },
  {
    name: 'rules',
    globs: ['.claude/rules/**'],
    words: [],
    labels: [],
  },
  {
    name: 'verification',
    globs: ['verification.json'],
    words: [],
    labels: [],
  },
  {
    name: 'deletions',
    globs: [],
    words: [],
    labels: ['deletion', 'breaking-change'],
  },
  {
    name: 'explicit',
    globs: [],
    words: [],
    labels: ['one-way-door', 'needs-chief'],
  },
];

// A removed file with one of these words in its path, or with one of these extensions, is lost data.
export const DELETION_DATA_WORDS: ReadonlyArray<string> = ['seed', 'fixture', 'backup', 'dump'];

export const DELETION_DATA_GLOBS: ReadonlyArray<string> = [
  '**/*.{sql,csv,tsv,sqlite,sqlite3,db,bak,parquet,ndjson,jsonl,dump}',
];

const normalWord = (word: string): string => {
  const lower = word.toLowerCase();
  if (lower.length > 4 && lower.endsWith('ies')) return `${lower.slice(0, -3)}y`;
  return lower.length > 3 && lower.endsWith('s') && !lower.endsWith('ss')
    ? lower.slice(0, -1)
    : lower;
};

// The words of a path: split at non-alphanumerics and camelCase steps, lower-cased, plurals dropped.
export const wordsOfPath = (path: string): Set<string> => {
  const parts = path
    .replaceAll(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .split(/[^A-Za-z0-9]+/u)
    .filter((part) => part !== '');
  return new Set(parts.map(normalWord));
};

const compiled = new Map<string, Bun.Glob>();

export const globMatches = (pattern: string, path: string): boolean => {
  let glob = compiled.get(pattern);
  if (glob === undefined) {
    glob = new Bun.Glob(pattern);
    compiled.set(pattern, glob);
  }
  return glob.match(path);
};

const onDoor = (door: Door, path: string): boolean => {
  const lower = path.toLowerCase();
  const asFolder = `${lower}/`;
  if (door.globs.some((pattern) => globMatches(pattern, lower) || globMatches(pattern, asFolder))) {
    return true;
  }
  const words = wordsOfPath(path);
  return door.words.some((word) => words.has(normalWord(word)));
};

// The doors a path is on, by name.
export const doorsOfPath = (path: string, declared: ReadonlyArray<Door> = []): Array<string> =>
  [...DOORS, ...declared].filter((door) => onDoor(door, path)).map((door) => door.name);

// The doors a label opens, by name; the label compared whole and case-insensitively.
export const doorsOfLabel = (label: string): Array<string> => {
  const lower = label.trim().toLowerCase();
  return DOORS.filter((door) => door.labels.includes(lower)).map((door) => door.name);
};

// Whether deleting this path loses data (it is not also a door path; the caller asks doorsOfPath).
export const isDataPath = (path: string): boolean => {
  const lower = path.toLowerCase();
  if (DELETION_DATA_GLOBS.some((pattern) => globMatches(pattern, lower))) return true;
  const words = wordsOfPath(path);
  return DELETION_DATA_WORDS.some((word) => words.has(normalWord(word)));
};
