import * as v from 'valibot';
import { scoreboardText } from '../../../shared/validation/ApiExchanges';
import { ApiDriveInputSchema, runApiDrive } from '../apiDrive';
import { artifactLink } from '../artifacts';
import { dialOfSession } from '../browserDriver';
import { HubToolError } from '../claude';
import type { HubCaller, HubOps } from '../claude';
import { loadRedactor } from '../secrets';
import { stillGranted } from './hubGrant';
import { ownedSession } from './sessions';

const refusalOf = (issue: v.BaseIssue<unknown>): string => {
  const where = issue.path?.map((step) => String(step.key)).join('.') ?? '';
  return `${where === '' ? 'The input' : where}: ${issue.message}`;
};

export const apiDriveOps = (caller: HubCaller & { agentId: number }): Pick<HubOps, 'apiDrive'> => {
  const { userId, sessionId } = caller;
  return {
    apiDrive: async (raw) => {
      await stillGranted(caller, 'mcp__hub__api_drive');
      const parsed = v.safeParse(ApiDriveInputSchema, raw);
      if (!parsed.success) throw new HubToolError(refusalOf(parsed.issues[0]));
      const session = await ownedSession(userId, sessionId);
      const outcome = await runApiDrive({
        owner: { userId, sessionId, projectId: session.noProject ? null : session.projectId },
        dial: dialOfSession(sessionId),
        input: parsed.output,
        redactor: await loadRedactor(userId),
      });
      if (!outcome.ok) throw new HubToolError(outcome.message);
      const { artifactId, problem, data } = outcome.value;
      return {
        scoreboard: scoreboardText(data),
        artifactId,
        link: artifactId === null ? null : artifactLink(artifactId),
        problem,
      };
    },
  };
};
