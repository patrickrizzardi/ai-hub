import { SCRIPT_DEFAULT_DWELL_MS } from './limits';
import type { DriveOutcome, DriveOwner } from './drive';
import { allowedHostsOfProject } from './allowedHosts';
import { checkDriveUrl } from './driveUrl';
import type { HostEntry } from './hostEntry';
import { driveOfSession, endSessionDrive } from './drives';
import type { PullRequestGiven } from './drives';
import { driveOk, driveRefused } from './result';
import type { DriveResult } from './result';
import type { ScriptFailure } from './scriptRunner';
import type { ScriptStep } from './scriptSteps';

export interface ScriptRequest {
  steps: ReadonlyArray<ScriptStep>;
  pullRequest: PullRequestGiven;
  latencyMs?: number | undefined;
  dwellMs?: number | undefined;
}

export type ScriptRunResult =
  | { ok: true; steps: number; seconds: number; outcome: DriveOutcome }
  | { ok: false; failure: ScriptFailure; routes: ReadonlyArray<string> };

const checkScript = (
  steps: ReadonlyArray<ScriptStep>,
  allowedHosts: ReadonlyArray<HostEntry>,
): DriveResult<null> => {
  const [first] = steps;
  if (first === undefined) return driveRefused('A script needs at least one step');
  if (first.do !== 'go') {
    return driveRefused(
      'A script starts with a go step, so the video starts on a rendered page; step 1 is ' +
        `"${first.do}"`,
    );
  }
  for (const [index, step] of steps.entries()) {
    if (step.do !== 'go') continue;
    const checked = checkDriveUrl(step.url, allowedHosts);
    if (!checked.ok) return driveRefused(`Step ${index + 1}: ${checked.message}`);
  }
  return driveOk(null);
};

export const runScriptDrive = async (
  owner: DriveOwner,
  request: ScriptRequest,
): Promise<DriveResult<ScriptRunResult>> => {
  const allowedHosts = await allowedHostsOfProject(owner.projectId);
  const checked = checkScript(request.steps, allowedHosts);
  if (!checked.ok) return checked;
  await endSessionDrive(owner.sessionId, 'replacedByScript', true, 'discard');
  const started = await driveOfSession(owner, 'script', request.pullRequest);
  if (!started.ok) return started;
  const { drive } = started.value;
  const startedAt = Date.now();
  const ran = await drive.runScript(request.steps, {
    dwellMs: request.dwellMs ?? SCRIPT_DEFAULT_DWELL_MS,
    latencyMs: request.latencyMs ?? 0,
    allowedHosts,
  });
  if (!ran.ok) {
    await endSessionDrive(owner.sessionId, 'scriptRefused', true, 'discard');
    return ran;
  }
  if (!ran.value.ok) {
    const routes = [...drive.routes()];
    await endSessionDrive(owner.sessionId, 'scriptFailed', true, 'discard');
    return driveOk({ ok: false, failure: ran.value.failure, routes });
  }
  const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
  const outcome = await endSessionDrive(owner.sessionId, 'scriptFinished', true);
  if (outcome === null) return driveRefused('The drive ended before the script finished');
  return driveOk({ ok: true, steps: ran.value.steps, seconds, outcome });
};
