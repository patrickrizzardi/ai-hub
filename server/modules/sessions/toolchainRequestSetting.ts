import * as v from 'valibot';
import { ToolchainRequestSettingPutSchema } from '../../../shared/validation/Toolchains';
import type { ToolchainRequestSetting } from '../../../shared/validation/Toolchains';
import { findChange, withdrawPending } from '../library/changes';
import {
  readRequestSetting,
  writeRequestSetting,
} from '../toolchains/toolchainRequestAvailability';
import { sendHubMessage } from './dispatch';
import { toolchainDecisionMessage } from './hubMessage';

/*
 * The owner's switch "can ask for toolchains" for one agent (Toolchains.ts GET and PUT
 * /agents/:id/toolchain-request-setting), and what turning it off does beside the setting: the
 * agent's waiting requests are withdrawn (library/changes.ts withdrawPending, status withdrawn, the
 * reason in decisionNote) and the agent is told of each by a hub message. It needs dispatch.ts, which
 * imports the tool's op, so it lives here and not in the toolchains module.
 */

const WITHDRAWN_FOR_AGENT = 'the owner switched off asking for toolchains for your agent';

export const findToolchainRequestSetting = readRequestSetting;

/*
 * Applies the body { canAsk }: off withdraws the agent's waiting requests, whose ids come back in
 * `withdrawnRequestIds`; on withdraws nothing. ValiError for a bad body, LibraryError 'notFound' for
 * another user's agent. Telling the agent never fails the switch: a message that cannot be sent is
 * logged.
 */
export const changeToolchainRequestSetting = async (
  userId: number,
  agentId: number,
  body: unknown,
): Promise<ToolchainRequestSetting> => {
  const { canAsk } = v.parse(ToolchainRequestSettingPutSchema, body);
  const written = await writeRequestSetting(userId, agentId, canAsk);
  if (canAsk) return written;
  const withdrawn = await withdrawPending(
    userId,
    { kind: 'toolchain', agentId },
    WITHDRAWN_FOR_AGENT,
  );
  for (const entry of withdrawn) {
    try {
      const change = await findChange(userId, entry.id);
      if (change.kind !== 'toolchain' || change.proposerSessionId === null) continue;
      await sendHubMessage(
        userId,
        change.proposerSessionId,
        toolchainDecisionMessage({
          changeId: change.id,
          name: change.proposed.name,
          status: 'withdrawn',
          note: change.decisionNote,
        }),
        null,
      );
    } catch (error) {
      console.error(
        `Telling the agent of the withdrawn toolchain request ${entry.id} failed`,
        error,
      );
    }
  }
  return { ...written, withdrawnRequestIds: withdrawn.map(({ id }) => id) };
};
