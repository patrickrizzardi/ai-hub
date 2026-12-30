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

const DELETE_TOOL: Record<LibraryDeletableKind, Parameters<typeof stillGranted>[1]> = {
  agent: 'mcp__hub__delete_agent',
  rule: 'mcp__hub__delete_rule',
  runbook: 'mcp__hub__delete_runbook',
  role: 'mcp__hub__delete_role',
};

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
