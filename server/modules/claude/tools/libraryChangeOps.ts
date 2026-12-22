import type {
  ChangeTarget,
  LibraryChangeDetail,
  LibraryDeleteProposal,
  LibraryToolProposal,
  LibraryChangeEntry,
  LibraryChangeListStatus,
} from '../../../../shared/validation/LibraryChange';

/*
 * The ops behind the Library change tools (sessions/hubLibraryWrite.ts), part of HubOps
 * (contract.ts), each bound to the calling session: the two that file a request (write_agent and
 * the other write tools; delete_agent and the other delete tools), and the three that reach the
 * requests the calling agent filed (list_library_changes, read_library_change and
 * withdraw_library_change, libraryChanges.ts; library/ownChanges.ts), the read also any request
 * still pending. Each of the three refuses, as a HubToolError naming why, a request that is missing,
 * another agent's (the read: a decided one of another agent's), or not a library change (a git or
 * SSH access request), and the withdrawal one that is no longer pending.
 */
export interface ProposeOutcome {
  changeId: number;
  // the caller's earlier pending request it replaced, for a kind that is not folded (null when none)
  replacedChangeId: number | null;
  // the names of the agents, other than the caller, whose text on that replaced request is gone
  // from the card (empty when the caller's own was replaced)
  replacedAuthors: Array<string>;
  textNote: { how: 'editsOnPending' | 'wholeTextOverEdit'; field: string } | null;
  // the card the proposal was folded into (the same as changeId), null for a new card
  foldedInto: number | null;
  // when folded: the names of every agent that wrote to the card
  authors: Array<string>;
}

export interface LibraryChangeOps {
  // records a change to the caller's user's library as a request for the owner's approval and
  // answers with its id at once; nothing is applied until the owner approves it. A change for an
  // item that already has a pending request is folded into that card (foldedInto is its id, authors
  // the names of every agent that wrote to it); a clash with it is refused as an error
  proposeLibraryChange: (proposal: LibraryToolProposal) => Promise<ProposeOutcome>;
  // the same for deleting one of the caller's user's items: recorded for the owner's approval,
  // deleted only once approved
  proposeLibraryDelete: (proposal: LibraryDeleteProposal) => Promise<ProposeOutcome>;
  // the agent's own requests, newest first; `more` is set when older ones were cut at the limit
  listLibraryChanges: (
    status: LibraryChangeListStatus,
  ) => Promise<{ entries: Array<LibraryChangeEntry>; more: boolean }>;
  // the request asked for by number, or every request pending for the item, whole with the
  // proposed fields; a pending one of any agent, a decided one only if the caller wrote to it
  readLibraryChange: (target: ChangeTarget) => Promise<Array<LibraryChangeDetail>>;
  // a pending request set to withdrawn, which the owner's Inbox then no longer offers for approval
  withdrawLibraryChange: (changeId: number) => Promise<LibraryChangeDetail>;
  releaseLibraryChange: (changeId: number) => Promise<LibraryChangeDetail>;
}
