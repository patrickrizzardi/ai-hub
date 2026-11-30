import type {
  LibraryChangeDetail,
  LibraryDeleteProposal,
  LibraryToolProposal,
  LibraryChangeEntry,
  LibraryChangeListStatus,
} from '../../../../shared/validation/LibraryChange';

/*
 * The ops behind the Library change tools (sessions/hubLibraryWrite.ts), part of HubOps
 * (contract.ts), each bound to the calling session: the two that file a request (write_agent and
 * the other write tools; delete_agent and the other delete tools), and the three that reach only
 * the requests the calling agent filed (list_library_changes, read_library_change and
 * withdraw_library_change, libraryChanges.ts; library/ownChanges.ts). Each of the three refuses, as a HubToolError naming why, a request that is missing,
 * another agent's, or not a library change (a git or SSH access request), and the withdrawal one
 * that is no longer pending.
 */
export interface LibraryChangeOps {
  // records a change to the caller's user's library as a request for the owner's approval and
  // answers with its id at once, and the id of the caller's earlier pending request for the same
  // item it replaced (null when none); nothing is applied until the owner approves it
  proposeLibraryChange: (
    proposal: LibraryToolProposal,
  ) => Promise<{ changeId: number; replacedChangeId: number | null }>;
  // the same for deleting one of the caller's user's items: recorded for the owner's approval,
  // deleted only once approved; answers with the request's id and the earlier pending delete of the
  // item it replaced (null when none)
  proposeLibraryDelete: (
    proposal: LibraryDeleteProposal,
  ) => Promise<{ changeId: number; replacedChangeId: number | null }>;
  // the agent's own requests, newest first; `more` is set when older ones were cut at the limit
  listLibraryChanges: (
    status: LibraryChangeListStatus,
  ) => Promise<{ entries: Array<LibraryChangeEntry>; more: boolean }>;
  // one request whole, with the proposed fields
  readLibraryChange: (changeId: number) => Promise<LibraryChangeDetail>;
  // a pending request set to withdrawn, which the owner's Inbox then no longer offers for approval
  withdrawLibraryChange: (changeId: number) => Promise<LibraryChangeDetail>;
}
