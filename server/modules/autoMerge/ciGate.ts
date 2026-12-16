import { HubToolError } from '../claude/tools/contract';
import { frontEndProofRefusal } from '../doorVerdict';
import type { ProofGatedPull } from '../doorVerdict';
import { checksNotPassed, checksNotReported } from '../doorVerdict/checkReports';
import type { CiFacts, ManifestFacts, ProtectionFacts } from '../doorVerdict/decide';
import { readBranchTip, readCi, readManifest } from '../doorVerdict/gather';
import { mappedChecks, VERIFICATION_MANIFEST_PATH } from '../doorVerdict/manifest';
import { readRequiredChecks } from '../doorVerdict/protection';

export interface CiGateFacts {
  ci: CiFacts;
  protection: ProtectionFacts;
  manifest: ManifestFacts;
}

const NO_EXCEPTION =
  "The owner is not asked about this merge, and does not grant exceptions to it: the project's merge setting is 'never ask', so CI is the only check.";

export const ciRefusal = (
  { ci, protection, manifest }: CiGateFacts,
  headSha: string,
): string | null => {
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
  if (manifest.kind === 'ok') {
    const notPassed = checksNotPassed(mappedChecks(manifest.mappings), ci).filter(
      (name) => !failed.includes(name) && !pending.includes(name),
    );
    if (notPassed.length > 0) {
      problems.push(
        `The check${notPassed.length === 1 ? '' : 's'} the base branch's ${VERIFICATION_MANIFEST_PATH} names, ${notPassed.join(', ')}, did not pass on head ${head}. Each must have reported success on this exact commit: a missing or skipped one counts as not passed. Find out why it did not run or pass (the workflow's trigger, a path filter, a cancelled run) and fix that root cause, then push and merge again. Do not remove it from the manifest.`,
      );
    }
  } else if (manifest.kind === 'unreadable' || manifest.kind === 'invalid') {
    problems.push(
      `${VERIFICATION_MANIFEST_PATH} could not be used on the base branch (${manifest.problem}), so the hub cannot tell which checks must pass.`,
    );
  }
  if (protection.kind === 'ok') {
    const missing = checksNotReported(protection.required, ci);
    if (missing.length > 0) {
      problems.push(
        `Required check${missing.length === 1 ? '' : 's'} ${missing.join(', ')} did not report on head ${head}. Find out why it did not run (the workflow's trigger, a path filter, a cancelled run) and fix that root cause, then push and merge again. Do not remove it from the required checks.`,
      );
    }
  }
  if (problems.length === 0 && !ci.checks.some((check) => check.verdict === 'pass')) {
    problems.push(`No CI check has passed on head ${head}. Get CI to run on this branch.`);
  }
  return problems.length === 0 ? null : `${problems.join(' ')} ${NO_EXCEPTION}`;
};

interface GatedPull {
  userId: number;
  projectId: number;
  token: string;
  slug: string;
  baseRef: string;
  headSha: string;
}

const readFacts = async (pull: GatedPull): Promise<CiGateFacts> => {
  try {
    const [ci, protection, manifest] = await Promise.all([
      readCi(pull.token, pull.slug, pull.headSha),
      readRequiredChecks(pull.token, pull.slug, pull.baseRef),
      readBranchTip(pull.token, pull.slug, pull.baseRef).then(async (baseSha) =>
        readManifest(pull.userId, pull.projectId, baseSha),
      ),
    ]);
    return { ci, protection, manifest };
  } catch (error) {
    console.error(`Reading the CI of ${pull.slug} at ${pull.headSha} for pr_merge failed`, error);
    throw new HubToolError(
      `CI could not be read on head ${pull.headSha.slice(0, 7)}, so the hub cannot tell that it passed: ${error instanceof Error ? error.message : 'unknown error'}. Try again shortly. ${NO_EXCEPTION}`,
    );
  }
};

export const ciRefusalOf = async (pull: GatedPull): Promise<string | null> => {
  try {
    return ciRefusal(await readFacts(pull), pull.headSha);
  } catch (error) {
    if (error instanceof HubToolError) return error.message;
    throw error;
  }
};

export const refuseUnlessCiPassed = async (pull: GatedPull): Promise<void> => {
  const refusal = await ciRefusalOf(pull);
  if (refusal !== null) throw new HubToolError(refusal);
};

export const refuseUnlessProven = async (pull: ProofGatedPull): Promise<void> => {
  const refusal = await frontEndProofRefusal(pull);
  if (refusal !== null) throw new HubToolError(refusal);
};
