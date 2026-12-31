import { parseArgs } from 'node:util';
import Project from '../server/database/models/Project';
import { computeDoorVerdict } from '../server/modules/doorVerdict/doorVerdict';
import { githubApi } from '../server/modules/github/client';
import { gitTokenOf, repoProjectFrom } from '../server/modules/worktrees/project';
import { errorText } from '../shared/utils/errorText';

/*
 * The door verdict's dry run over real pull requests (card #1725, server/modules/doorVerdict/):
 *
 *   bun scripts/door-dry-run.ts --user <userId> [--project <id> …] [--per-project 10] [--pr <projectId>/<number> …]
 *
 * For each of the user's projects that has a GitHub repository (or only the --project ones) it lists
 * the repository's most recently updated pull requests, open or closed (--per-project of them, 10 by
 * default), computes each one's verdict with the user's own GitHub token, and prints a markdown
 * table of project, pull request, state, head, verdict and reason, then the counts. --pr names
 * pull requests to add. It writes only the verdict rows (prDoorVerdicts) and merges nothing: every
 * GitHub request it makes goes through a guard that refuses any method but GET, and the count of
 * requests per method is printed at the end (the log ends with "merges: 0").
 *
 * It uses the database the server environment names, like the other scripts here: run it where the
 * server runs.
 */

const { values } = parseArgs({
  options: {
    user: { type: 'string' },
    project: { type: 'string', multiple: true },
    'per-project': { type: 'string', default: '10' },
    pr: { type: 'string', multiple: true },
  },
});

const userId = Number(values.user);
if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('--user <userId> is required');
const perProject = Number(values['per-project']);
if (!Number.isSafeInteger(perProject) || perProject < 1) {
  throw new Error('--per-project must be a positive whole number');
}

const requestsByMethod = new Map<string, number>();
const realRequest = githubApi.request.bind(githubApi);
githubApi.request = async <T>(
  ...[token, method, path, body]: Parameters<typeof githubApi.request>
): Promise<T> => {
  requestsByMethod.set(method, (requestsByMethod.get(method) ?? 0) + 1);
  if (method !== 'GET') throw new Error(`The dry run refuses a ${method} to GitHub: ${path}`);
  return realRequest<T>(token, method, path, body);
};

interface ListedPull {
  number: number;
  title?: string;
  state?: string;
  merged_at?: string | null;
}

const projects = (await Project.findAll({ where: { userId } }))
  .map(repoProjectFrom)
  .filter((project) => project.github !== null)
  .filter((project) => values.project === undefined || values.project.includes(String(project.id)));

const targets: Array<{ projectId: number; name: string; slug: string; number: number }> = [];
const token = await gitTokenOf(userId);
for (const project of projects) {
  if (project.github === null) continue;
  const listed = await githubApi.request<Array<ListedPull>>(
    token,
    'GET',
    `/repos/${project.github.slug}/pulls?state=all&sort=updated&direction=desc&per_page=${perProject}`,
  );
  for (const pull of listed) {
    targets.push({
      projectId: project.id,
      name: project.name,
      slug: project.github.slug,
      number: pull.number,
    });
  }
}
for (const given of values.pr ?? []) {
  const [projectText = '', numberText = ''] = given.split('/');
  const project = projects.find((candidate) => String(candidate.id) === projectText);
  if (project?.github === undefined || project.github === null || !/^[1-9]\d*$/u.test(numberText)) {
    throw new Error(
      `--pr ${given}: want <projectId>/<number> of a project with a GitHub repository`,
    );
  }
  targets.push({
    projectId: project.id,
    name: project.name,
    slug: project.github.slug,
    number: Number(numberText),
  });
}

const cell = (text: string): string =>
  text.replaceAll('|', '\\|').replaceAll('\n', ' ').slice(0, 220);

const rows: Array<string> = [];
const counts = new Map<string, number>();
for (const target of targets) {
  try {
    const view = await computeDoorVerdict(userId, target.projectId, target.number);
    counts.set(view.verdict, (counts.get(view.verdict) ?? 0) + 1);
    const reason =
      view.reasons.map((entry) => entry.text).join('; ') ||
      'CI green and every touched feature driven';
    rows.push(
      `| ${cell(target.name)} | ${target.slug}#${target.number} | ${view.headSha.slice(0, 7)} | ${view.verdict} | ${cell(reason)} |`,
    );
  } catch (error) {
    counts.set('error', (counts.get('error') ?? 0) + 1);
    rows.push(
      `| ${cell(target.name)} | ${target.slug}#${target.number} | | error | ${cell(errorText(error))} |`,
    );
  }
}

console.log('| Project | PR | Head | Verdict | Reason |');
console.log('|---|---|---|---|---|');
for (const row of rows) console.log(row);
console.log('');
console.log(
  `pull requests: ${targets.length}; ${[...counts].map(([verdict, count]) => `${verdict} ${count}`).join(', ')}`,
);
console.log(
  `GitHub requests by method: ${[...requestsByMethod].map(([method, count]) => `${method} ${count}`).join(', ')}`,
);
const writes = [...requestsByMethod].filter(([method]) => method !== 'GET');
console.log(`merges: 0; GitHub write requests attempted (all refused): ${writes.length}`);
process.exit(0);
