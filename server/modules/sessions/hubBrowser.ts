import { Buffer } from 'node:buffer';
import type { attachedHubTools } from '../../../shared/validation/Claude';
import type { DriveOwner } from '../browserDriver/drive';
import { driveOfSession, endSessionDrive } from '../browserDriver/drives';
import type { DriveStarted, PullRequestGiven } from '../browserDriver/drives';
import { MAX_SCREENSHOT_RETURNED_BYTES } from '../browserDriver/limits';
import type { DriveResult } from '../browserDriver/result';
import { HubToolError } from '../claude/tools/contract';
import type { HubCaller, HubOps } from '../claude/tools/contract';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

/*
 * The hub operations behind the browser tools (claude/tools/browser.ts), bound to the calling
 * session and its user. The drive is the session's own, found by the session id, and the project is
 * the session's row now (so a change_project is followed). Each call checks the grant again
 * (hubGrant.ts stillGranted), so unticking a tool on the agent refuses its next call.
 */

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

  // the drive for one tool's call: the grant checked, the drive opened if there is none
  const driveFor = async (
    toolName: (typeof attachedHubTools)[number],
    given: PullRequestGiven = {},
  ): Promise<DriveStarted> => {
    await stillGranted(caller, toolName);
    return unwrap(await driveOfSession(await ownerOf(), given));
  };

  return {
    browser: {
      startDrive: async ({ prNumber, headSha }) => {
        const { drive, opened, note } = await driveFor('mcp__hub__browser_start_drive', {
          prNumber,
          prHeadSha: headSha,
        });
        return { opened, ...drive.pullRequestOfDrive(), note };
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
      endDrive: async () => {
        await stillGranted(caller, 'mcp__hub__browser_end_drive');
        return endSessionDrive(sessionId, 'ended', true);
      },
    },
  };
};
