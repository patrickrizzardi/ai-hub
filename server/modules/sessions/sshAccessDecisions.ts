import LibraryChange from '../../database/models/LibraryChange';
import type {
  SshAccessChangeFields,
  LibraryChangeDetail,
  LibraryChangeEntry,
} from '../../../shared/validation/LibraryChange';
import { SshRequestSettingPutSchema } from '../../../shared/validation/SshAccess';
import type { SshRequestSetting } from '../../../shared/validation/SshAccess';
import type { SshSettingsView } from '../../../shared/validation/Server';
import { parseInput, succeed } from '../hostAccess/errors';
import type { HostAccessResult } from '../hostAccess/errors';
import { readRequestSetting, writeRequestSetting } from '../hostAccess/sshRequestAvailability';
import { updateSshSettings } from '../hostAccess/sshSwitch';
import { findChange, withdrawPending } from '../library/changes';
import { sendHubMessage } from './dispatch';
import { sshAccessDecisionMessage } from './hubMessage';
import { ownedSession } from './sessions';
import { asSshChange, decisionOf, deliverToWaiter, eventOf, logEvent } from './sshAccessRequests';
import type { SshChange } from './sshAccessRequests';

/*
 * What the owner's decision on an agent's request for SSH access, and the switches that withdraw
 * one, do beside the change itself (the routing and the tool's own call are sshAccessRequests.ts,
 * which this file may not be imported by: it needs dispatch.ts, which imports the tool's op):
 *
 *  - The decision. Approving or rejecting goes through changeDecisions.ts, which calls
 *    afterSshDecision: it logs the event, and tells the agent, either by waking the call that
 *    waits in the chat (which then reads the decision itself) or by a hub message.
 *  - Withdrawal. Turning asking off for an agent, or the user's SSH switch off, withdraws the
 *    requests waiting (library/changes.ts withdrawPending); each is logged and its agent told, and
 *    the ids come back for the owner's Undo (library/changes.ts restoreChange).
 *  - What the chat reads again after a reload: a session's requests.
 */

const WITHDRAWN_FOR_AGENT = 'the owner switched off asking for SSH access for your agent';
const WITHDRAWN_FOR_SSH = 'the owner switched SSH off';

const tellAgent = async (userId: number, change: SshChange): Promise<void> => {
  const decision = await decisionOf(userId, change);
  if (decision === null || change.proposerSessionId === null) return;
  await sendHubMessage(userId, change.proposerSessionId, sshAccessDecisionMessage(decision), null);
};

/*
 * After the owner approved or rejected a request (changeDecisions.ts): logs the decision and tells
 * the agent. A call still waiting in the chat is woken and reads the decision itself, so it gets no
 * message; any other agent is sent one. Never throws: the decision is made and stays.
 */
export const afterSshDecision = async (
  userId: number,
  detail: LibraryChangeDetail,
): Promise<void> => {
  const change = asSshChange(detail);
  if (change === null || (change.status !== 'approved' && change.status !== 'rejected')) return;
  try {
    const { grantedUntil } = change.proposed;
    await logEvent({
      ...eventOf(change),
      userId,
      eventKind: change.status,
      // an approval is logged with what it granted, and what was asked when the owner changed it
      ...(change.status === 'approved' && grantedUntil !== undefined
        ? { accessUntil: grantedUntil, accessAskedUntil: change.proposed.until }
        : {}),
      grantId: change.status === 'approved' ? change.targetId : null,
      reason: change.status === 'approved' ? change.reason : change.decisionNote,
    });
    if (deliverToWaiter(change.id)) return;
    await tellAgent(userId, change);
  } catch (error) {
    console.error(
      `Telling session ${change.proposerSessionId} of request ${change.id} failed`,
      error,
    );
  }
};

/*
 * After an approval the hub refused (the agent is gone or may not ask, SSH is off, no server): the
 * request stays pending and the refusal is logged as an event. Anything else that went wrong (a
 * request already decided, one that is not an access request) logs nothing.
 */
export const afterSshApprovalRefused = async (
  userId: number,
  id: number,
  message: string,
): Promise<void> => {
  try {
    const row = await LibraryChange.findOne({ where: { id, userId, kind: 'sshAccess' } });
    if (row === null || row.status !== 'pending') return;
    const proposed = row.proposed as SshAccessChangeFields;
    await logEvent({
      userId,
      sessionId: row.proposerSessionId,
      agentId: row.proposerAgentId,
      eventKind: 'refused',
      requestId: row.id,
      accessUntil: proposed.until,
      accessLevel: proposed.level,
      accessAskedUntil: null,
      grantId: null,
      reason: message,
    });
  } catch (error) {
    console.error(`Logging the refused approval of request ${id} failed`, error);
  }
};

/*
 * Withdraws the user's waiting requests (all, or one agent's), logs each and tells its agent: a
 * call waiting in the chat is woken and answers it itself, any other agent gets a hub message.
 * Answers the entries withdrawn. Never throws past the withdrawal itself.
 */
const withdrawAndTell = async (
  userId: number,
  scope: { agentId?: number },
  why: string,
): Promise<Array<LibraryChangeEntry>> => {
  const entries = await withdrawPending(userId, { kind: 'sshAccess', ...scope }, why);
  for (const entry of entries) {
    try {
      const change = asSshChange(await findChange(userId, entry.id));
      if (change === null) continue;
      await logEvent({
        ...eventOf(change),
        userId,
        eventKind: 'withdrawn',
        grantId: null,
        reason: why,
      });
      if (!deliverToWaiter(change.id)) await tellAgent(userId, change);
    } catch (error) {
      console.error(`Telling the agent of the withdrawn request ${entry.id} failed`, error);
    }
  }
  return entries;
};

/*
 * The owner's switch "Can ask for SSH access" for one agent (SshAccess.ts PUT). Off withdraws the
 * agent's waiting requests; their ids come back for the Undo. 'invalid' for a bad body, 'notFound'
 * for another user's agent.
 */
export const changeRequestSetting = async (
  userId: number,
  agentId: number,
  body: unknown,
): Promise<HostAccessResult<SshRequestSetting>> => {
  const parsed = parseInput(SshRequestSettingPutSchema, body);
  if (!parsed.ok) return parsed;
  const written = await writeRequestSetting(userId, agentId, parsed.value.canAsk);
  if (!written.ok || parsed.value.canAsk) return written;
  const withdrawn = await withdrawAndTell(userId, { agentId }, WITHDRAWN_FOR_AGENT);
  return succeed({ ...written.value, withdrawnRequestIds: withdrawn.map(({ id }) => id) });
};

export const findRequestSetting = readRequestSetting;

/*
 * The user's SSH switch (Server.ts PATCH /server-settings). Turning it off withdraws every waiting
 * request of the user's agents; their ids come back for the Undo.
 */
export const changeSshSwitch = async (userId: number, body: unknown): Promise<SshSettingsView> => {
  const view = await updateSshSettings(userId, body);
  const withdrawn = view.sshEnabled ? [] : await withdrawAndTell(userId, {}, WITHDRAWN_FOR_SSH);
  return { ...view, withdrawnRequestIds: withdrawn.map(({ id }) => id) };
};

// Every request one of the user's sessions made, oldest first, whole; another user's session is
// 'notFound' as ownedSession answers it. What the chat reads to show its cards again after a reload.
export const listSessionRequests = async (
  userId: number,
  sessionId: string,
): Promise<Array<LibraryChangeDetail>> => {
  const session = await ownedSession(userId, sessionId);
  const rows = await LibraryChange.findAll({
    attributes: ['id'],
    where: { userId, kind: 'sshAccess', proposerSessionId: session.id },
    order: [['id', 'ASC']],
  });
  const details: Array<LibraryChangeDetail> = [];
  for (const { id } of rows) details.push(await findChange(userId, id));
  return details;
};
