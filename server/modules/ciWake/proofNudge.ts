import type { FrontEndProof } from '../doorVerdict';

const SHORT_SHA_LENGTH = 7;

type JudgedProof = Extract<FrontEndProof, { kind: 'judged' }>;

export const proofNudgeMessage = (
  pull: { number: number; headSha: string },
  proof: JudgedProof,
  fence: (text: string) => string,
  note: () => string | null,
): string => {
  const undriven = proof.entries.filter((entry) => entry.drivenBy.length === 0);
  const lines = undriven.map(
    (entry) =>
      `  ${fence(entry.id)} (${fence(entry.title)}): routes ${entry.routes.map(fence).join(', ') || '(none)'}`,
  );
  return [
    `The checks on pull request #${pull.number} (head ${pull.headSha.slice(0, SHORT_SHA_LENGTH)}, full sha ${pull.headSha}) are green, but the hub holds the merge: ${undriven.length} touched front-end feature${undriven.length === 1 ? ' was' : 's were'} not driven at this head. You opened this pull request, so the hub tells you; nobody else was told. Not driven:`,
    ...lines,
    'Drive each at this commit with one browser_run_script call from your worktree, its steps visiting a route of each (pr_proof lists the changed files and the finished drives). The hub records the commit and the pull request itself. This message comes once per head commit.',
    note() ?? '',
  ]
    .filter((line) => line !== '')
    .join('\n');
};
