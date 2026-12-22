import * as v from 'valibot';
import type {
  LibraryChangeKind,
  LibraryDeletableKind,
} from '../../../shared/validation/LibraryChange';
import { HubToolError } from '../claude/tools/contract';
import type { LibraryChangeOps } from '../claude/tools/libraryChangeOps';
import type { HubCaller } from '../claude/tools/contract';
import { proposeChange, proposeDelete } from '../library/changes';
import {
  findOwnChanges,
  findReadableChanges,
  releaseHeldChange,
  withdrawOwnChange,
} from '../library/ownChanges';
import { LibraryError } from '../library/errors';
import { issuesText } from '../validation/issueText';
import { stillGranted } from './hubGrant';

/*
 * The hub operations behind write_agent, write_rule, write_runbook, write_role and write_project
 * (claude/tools/writeLibrary.ts), write_org (writeOrg.ts), and behind delete_agent, delete_rule, delete_runbook and
 * delete_role (deleteLibrary.ts, library/changes.ts proposeDelete), and behind list_library_changes,
 * read_library_change and withdraw_library_change (claude/tools/libraryChanges.ts; library/ownChanges.ts: the list and the withdrawal take only the caller's own requests, the read also any pending one),
 * bound to the calling session's user, agent and session, which become the request's owner and
 * proposer. It records the change for the owner's approval through the library module
 * (library/changes.ts proposeChange) and never applies it; a proposal for an item that already has a
 * pending request, from any agent, is folded into that one card, whose id it answers with. Each tool is granted by attaching it to
 * the agent (org/reach.ts grantedHubTools), and every call checks the grant again (hubGrant.ts), so
 * taking it off the agent refuses the next call of a session already running.
 *
 * What the library refuses (a field its schema refuses, an id that is not the user's, a name taken,
 * a change that changes nothing, the cap on pending requests) reaches the agent as the tool's error,
 * a field named by its path.
 */

// a git action is never proposed through these tools: the git tools ask for it (worktrees/gated.ts)
const TOOL: Record<
  Exclude<LibraryChangeKind, 'git' | 'sshAccess' | 'toolchain'>,
  Parameters<typeof stillGranted>[1]
> = {
  agent: 'mcp__hub__write_agent',
  rule: 'mcp__hub__write_rule',
  runbook: 'mcp__hub__write_runbook',
  role: 'mcp__hub__write_role',
  project: 'mcp__hub__write_project',
  org: 'mcp__hub__write_org',
};

// a project has no delete tool: it is never deleted by request
const DELETE_TOOL: Record<LibraryDeletableKind, Parameters<typeof stillGranted>[1]> = {
  agent: 'mcp__hub__delete_agent',
  rule: 'mcp__hub__delete_rule',
  runbook: 'mcp__hub__delete_runbook',
  role: 'mcp__hub__delete_role',
};

// A refusal from the library in the words the agent reads; anything else is not the agent's to see.
export const asToolError = (error: unknown): unknown => {
  if (error instanceof LibraryError) return new HubToolError(error.message);
  if (error instanceof v.ValiError) return new HubToolError(issuesText(error.issues));
  return error;
};

export const libraryWriteOps = (caller: HubCaller & { agentId: number }): LibraryChangeOps => ({
  proposeLibraryChange: async (proposal) => {
    await stillGranted(caller, TOOL[proposal.kind]);
    try {
      const { entry, replaced, replacedAuthors, textNote, foldedInto, authors } =
        await proposeChange(caller, proposal);
      return {
        changeId: entry.id,
        replacedChangeId: replaced.at(-1) ?? null,
        replacedAuthors,
        textNote,
        foldedInto,
        authors,
      };
    } catch (error) {
      throw asToolError(error);
    }
  },
  proposeLibraryDelete: async (proposal) => {
    await stillGranted(caller, DELETE_TOOL[proposal.kind]);
    try {
      const { entry, replaced, replacedAuthors, textNote, foldedInto, authors } =
        await proposeDelete(caller, proposal);
      return {
        changeId: entry.id,
        replacedChangeId: replaced.at(-1) ?? null,
        replacedAuthors,
        textNote,
        foldedInto,
        authors,
      };
    } catch (error) {
      throw asToolError(error);
    }
  },
  listLibraryChanges: async (status) => {
    await stillGranted(caller, 'mcp__hub__list_library_changes');
    try {
      return await findOwnChanges(caller, { status });
    } catch (error) {
      throw asToolError(error);
    }
  },
  readLibraryChange: async (target) => {
    await stillGranted(caller, 'mcp__hub__read_library_change');
    try {
      return await findReadableChanges(caller, target);
    } catch (error) {
      throw asToolError(error);
    }
  },
  withdrawLibraryChange: async (changeId) => {
    await stillGranted(caller, 'mcp__hub__withdraw_library_change');
    try {
      return await withdrawOwnChange(caller, changeId);
    } catch (error) {
      throw asToolError(error);
    }
  },
  releaseLibraryChange: async (changeId) => {
    await stillGranted(caller, 'mcp__hub__release_library_change');
    try {
      return await releaseHeldChange(caller, changeId);
    } catch (error) {
      throw asToolError(error);
    }
  },
});
