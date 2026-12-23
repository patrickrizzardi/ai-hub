import { Buffer } from 'node:buffer';
import type { attachedHubTools } from '../../../shared/validation/Claude';
import type { DriveOwner } from '../browserDriver/drive';
import { driveOfSession, endSessionDrive } from '../browserDriver/drives';
import { runScriptDrive } from '../browserDriver';
import type { DriveStarted, PullRequestGiven } from '../browserDriver/drives';
import { MAX_SCREENSHOT_RETURNED_BYTES } from '../browserDriver/limits';
import type { DriveResult } from '../browserDriver/result';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { driveCardWarning } from './driveCard';
import { pullRequestOfDrive } from './driveCommit';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

const unwrap = <Value>(result: DriveResult<Value>): Value => {
  if (!result.ok) throw new HubToolError(result.message);
  return result.value;
};

export const browserOps = (caller: HubCaller & { agentId: number }): Pick<HubOps, 'browser'> => {
  const { userId, sessionId } = caller;

  const ownerOf = async (): Promise<DriveOwner> => {
    const session = await ownedSession(userId, sessionId);
    return { userId, sessionId, projectId: session.noProject ? null : session.projectId };
  };

  const driveFor = async (
    toolName: (typeof attachedHubTools)[number],
    given: PullRequestGiven = {},
  ): Promise<DriveStarted> => {
    await stillGranted(caller, toolName);
    return unwrap(await driveOfSession(await ownerOf(), 'manual', given));
  };

  return {
    browser: {
      startDrive: async ({ prNumber, headSha }) => {
        const { drive, opened, note } = await driveFor(
          'mcp__hub__browser_start_drive',
          await pullRequestOfDrive(userId, sessionId, { prNumber, prHeadSha: headSha }),
        );
        return {
          opened,
          ...drive.pullRequestOfDrive(),
          note,
          warning: await driveCardWarning(userId, sessionId),
        };
      },
      navigate: async ({ url }) => {
        const { drive, note } = await driveFor('mcp__hub__browser_navigate');
        return { route: unwrap(await drive.navigate(url)), note };
      },
      snapshot: async () => {
        const { drive, note } = await driveFor('mcp__hub__browser_snapshot');
        return { text: unwrap(await drive.snapshot()), note };
      },
      click: async ({ role, name }) => {
        const { drive, note } = await driveFor('mcp__hub__browser_click');
        return { route: unwrap(await drive.click(role, name)), note };
      },
      type: async ({ role, name, text, submit }) => {
        const { drive, note } = await driveFor('mcp__hub__browser_type');
        return { route: unwrap(await drive.type(role, name, text, submit)), note };
      },
      screenshot: async ({ label, fullPage }) => {
        const { drive, note } = await driveFor('mcp__hub__browser_screenshot');
        const taken = unwrap(await drive.screenshot(label, fullPage));
        return {
          number: taken.number,
          route: taken.route,
          bytes: taken.data.length,
          png:
            taken.data.length <= MAX_SCREENSHOT_RETURNED_BYTES
              ? Buffer.from(taken.data).toString('base64')
              : null,
          note,
        };
      },
      runScript: async ({ steps, prNumber, headSha, latencyMs, dwellMs }) => {
        await stillGranted(caller, 'mcp__hub__browser_run_script');
        const warning = await driveCardWarning(userId, sessionId);
        const ran = unwrap(
          await runScriptDrive(await ownerOf(), {
            steps,
            pullRequest: await pullRequestOfDrive(userId, sessionId, {
              prNumber,
              prHeadSha: headSha,
            }),
            latencyMs,
            dwellMs,
          }),
        );
        if (ran.ok) return { ...ran, warning };
        const { failure } = ran;
        return {
          ok: false,
          warning,
          step: failure.step,
          stepText: failure.stepText,
          reason: failure.reason,
          routes: ran.routes,
          snapshot: failure.snapshot,
          png:
            failure.screenshot === null ? null : Buffer.from(failure.screenshot).toString('base64'),
        };
      },
      endDrive: async () => {
        await stillGranted(caller, 'mcp__hub__browser_end_drive');
        return endSessionDrive(sessionId, 'ended', true);
      },
    },
  };
};
