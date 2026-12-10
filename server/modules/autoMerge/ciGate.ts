import { HubToolError } from '../claude/tools/contract';
import type { CiFacts, ProtectionFacts } from '../doorVerdict/decide';
import { readCi } from '../doorVerdict/gather';
import { readRequiredChecks } from '../doorVerdict/protection';

export interface CiGateFacts {
  ci: CiFacts;
  protection: ProtectionFacts;
}

const NO_EXCEPTION =
  "The owner is not asked about this merge, and does not grant exceptions to it: the project's merge setting is 'never ask', so CI is the only check.";

export const ciRefusal = ({ ci, protection }: CiGateFacts, headSha: string): string | null => {
  const head = headSha.slice(0, 7);
  const problems: Array<string> = [];
  const failed = ci.checks.filter((check) => check.verdict === 'fail').map((check) => check.name);
  if (failed.length > 0) {
    problems.push(
      `CI failed on head ${head}: ${failed.join(', ')}. Fix the root cause of each failure, not the symptom: read the log with ci_logs, change the code the failure points at, push, and merge again once CI is green. Do not re-run the check to get a pass, do not disable, skip or loosen it, and do not ask the owner for an exception.`,
    );
  }
  const pending = ci.checks
    .filter((check) => check.verdict === 'pending')
    .map((check) => check.name);
  if (pending.length > 0 || ci.running > 0) {
    problems.push(
      `CI has not finished on head ${head}${pending.length === 0 ? '' : `: ${pending.join(', ')}`}${ci.running === 0 ? '' : ` (${ci.running} workflow runs not finished)`}. Wait for it with wait_for_checks, then merge again.`,
    );
  }
  if (protection.kind === 'ok') {
    const reported = new Set(
      ci.checks
        .filter((check) => check.verdict === 'pass' || check.verdict === 'skipped')
        .map((check) => check.name),
    );
    const failedOrPending = new Set([...failed, ...pending]);
    const missing = protection.required.filter(
      (name) => !reported.has(name) && !failedOrPending.has(name),
    );
    if (missing.length > 0) {
      problems.push(
        `Required check${missing.length === 1 ? '' : 's'} ${missing.join(', ')} did not report on head ${head}. Find out why it did not run (the workflow's trigger, a path filter, a cancelled run) and fix that root cause, then push and merge again. Do not remove it from the required checks.`,
      );
    }
  } else {
    problems.push(
      `The checks the base branch requires could not be read (${protection.problem}), so the hub cannot tell whether one is missing.`,
    );
  }
  if (problems.length === 0 && !ci.checks.some((check) => check.verdict === 'pass')) {
    problems.push(`No CI check has passed on head ${head}. Get CI to run on this branch.`);
  }
  return problems.length === 0 ? null : `${problems.join(' ')} ${NO_EXCEPTION}`;
};

const readFacts = async (pull: {
  token: string;
  slug: string;
  baseRef: string;
  headSha: string;
}): Promise<CiGateFacts> => {
  try {
    const [ci, protection] = await Promise.all([
      readCi(pull.token, pull.slug, pull.headSha),
      readRequiredChecks(pull.token, pull.slug, pull.baseRef),
    ]);
    return { ci, protection };
  } catch (error) {
    console.error(`Reading the CI of ${pull.slug} at ${pull.headSha} for pr_merge failed`, error);
    throw new HubToolError(
      `CI could not be read on head ${pull.headSha.slice(0, 7)}, so the hub cannot tell that it passed: ${error instanceof Error ? error.message : 'unknown error'}. Try again shortly. ${NO_EXCEPTION}`,
    );
  }
};

export const refuseUnlessCiPassed = async (pull: {
  token: string;
  slug: string;
  baseRef: string;
  headSha: string;
}): Promise<void> => {
  const refusal = ciRefusal(await readFacts(pull), pull.headSha);
  if (refusal !== null) throw new HubToolError(refusal);
};
