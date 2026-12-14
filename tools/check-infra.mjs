import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const TOOL_DIRECTORY = '.cache/bin';
const RELEASES = 'https://github.com';
const ACTIONLINT_VERSION = '1.7.12';
const HADOLINT_VERSION = '2.16.1';
const ACTIONLINT_BUILDS = {
  'linux-x64': {
    asset: 'linux_amd64',
    sha256: '8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8',
  },
  'linux-arm64': {
    asset: 'linux_arm64',
    sha256: '325e971b6ba9bfa504672e29be93c24981eeb1c07576d730e9f7c8805afff0c6',
  },
};
const HADOLINT_BUILDS = {
  'linux-x64': {
    asset: 'linux-x86_64',
    sha256: 'a61d39d96e6567f80066a978f37374116392ebae7024f1e09130eb1c96402244',
  },
  'linux-arm64': {
    asset: 'linux-arm64',
    sha256: '1456de767eff1cdd566a4a2f73d600f98d9f7af7e010212de98b40a02e02802e',
  },
};
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const DOCKERFILE = /(^|\/)(Dockerfile(\.[^/]+)?|[^/]+\.Dockerfile)$/;
const ACTIONLINT_FAILED_MESSAGE = [
  'actionlint found problems in the workflow files above.',
  'Fix the root cause: correct the workflow at the line each problem names (the step, expression, input or job).',
  'These are not fixes: deleting the job or step, `|| true` or continue-on-error, an ignore: entry in .github/actionlint.yaml, a `shellcheck disable` comment, or taking the file out of this check.',
].join('\n');
const HADOLINT_FAILED_MESSAGE = [
  'hadolint found problems in the Dockerfiles above.',
  'Fix the root cause: change the Dockerfile at the line each rule names (the rule id links to its explanation).',
  'These are not fixes: a `# hadolint ignore=` comment, an ignored list in .hadolint.yaml, a lower --failure-threshold, or taking the file out of this check.',
].join('\n');

const platformKey = `${process.platform}-${process.arch}`;

const failWith = (message, exitCode) => {
  console.error(message);
  return process.exit(exitCode);
};

const listTrackedAndNewFiles = () =>
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    encoding: 'utf8',
    maxBuffer: 2 ** 28,
  })
    .split('\0')
    .filter((file) => file !== '' && existsSync(file));

const download = async (url, expectedSha256) => {
  const response = await fetch(url);
  if (!response.ok) {
    return failWith(
      `Cannot download ${url}: HTTP ${response.status}. Retry; if it keeps failing, the pinned release moved: fix the pin in tools/check-infra.mjs, do not skip this check.`,
      2,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const actualSha256 = createHash('sha256').update(bytes).digest('hex');
  if (actualSha256 !== expectedSha256) {
    return failWith(
      `${url} has sha256 ${actualSha256}, but tools/check-infra.mjs pins ${expectedSha256}. Do not run this download. Find out why the release changed before changing the pin.`,
      2,
    );
  }
  return bytes;
};

const buildFor = (builds, toolName) => {
  const build = builds[platformKey];
  if (build !== undefined) return build;
  return failWith(
    `No pinned ${toolName} build for ${platformKey} in tools/check-infra.mjs (it has: ${Object.keys(builds).join(', ')}). Add a build with its sha256 from the release page; do not skip this check.`,
    2,
  );
};

const installActionlint = async () => {
  const binaryPath = path.join(TOOL_DIRECTORY, `actionlint-${ACTIONLINT_VERSION}`);
  if (existsSync(binaryPath)) return binaryPath;
  const { asset, sha256 } = buildFor(ACTIONLINT_BUILDS, 'actionlint');
  const url = `${RELEASES}/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_${asset}.tar.gz`;
  const archive = await download(url, sha256);
  const scratchDirectory = mkdtempSync(path.join(tmpdir(), 'actionlint-'));
  try {
    writeFileSync(path.join(scratchDirectory, 'actionlint.tar.gz'), archive);
    execFileSync('tar', ['-xzf', 'actionlint.tar.gz', 'actionlint'], { cwd: scratchDirectory });
    mkdirSync(TOOL_DIRECTORY, { recursive: true });
    execFileSync('mv', [path.join(scratchDirectory, 'actionlint'), binaryPath]);
  } finally {
    rmSync(scratchDirectory, { recursive: true, force: true });
  }
  return binaryPath;
};

const installHadolint = async () => {
  const binaryPath = path.join(TOOL_DIRECTORY, `hadolint-${HADOLINT_VERSION}`);
  if (existsSync(binaryPath)) return binaryPath;
  const { asset, sha256 } = buildFor(HADOLINT_BUILDS, 'hadolint');
  const url = `${RELEASES}/hadolint/hadolint/releases/download/v${HADOLINT_VERSION}/hadolint-${asset}`;
  mkdirSync(TOOL_DIRECTORY, { recursive: true });
  writeFileSync(binaryPath, await download(url, sha256));
  chmodSync(binaryPath, 0o755);
  return binaryPath;
};

const runTool = (binaryPath, files, failedMessage) => {
  const run = spawnSync(binaryPath, files, { stdio: 'inherit' });
  if (run.error !== undefined) return failWith(`Cannot run ${binaryPath}: ${run.error.message}`, 2);
  if (run.status === 0) return true;
  console.error(failedMessage);
  return false;
};

const trackedFiles = listTrackedAndNewFiles();
const workflowFiles = trackedFiles.filter((file) => WORKFLOW_FILE.test(file));
const dockerfiles = trackedFiles.filter((file) => DOCKERFILE.test(file));
if (workflowFiles.length === 0) {
  failWith(
    'No workflow file under .github/workflows/. This check guards the CI files, and a project without CI has no required checks. Add the CI workflow; do not remove this check.',
    1,
  );
}

const actionlintPassed = runTool(
  await installActionlint(),
  workflowFiles,
  ACTIONLINT_FAILED_MESSAGE,
);
const hadolintPassed =
  dockerfiles.length === 0 ||
  runTool(await installHadolint(), dockerfiles, HADOLINT_FAILED_MESSAGE);
const allPassed = actionlintPassed && hadolintPassed;
if (allPassed) {
  console.log(
    `infra: ${workflowFiles.length} workflow file(s), ${dockerfiles.length} Dockerfile(s) checked.`,
  );
}
process.exit(allPassed ? 0 : 1);
