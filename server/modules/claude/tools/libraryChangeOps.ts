import type {
  ChangeTarget,
  LibraryChangeDetail,
  LibraryDeleteProposal,
  LibraryToolProposal,
  LibraryChangeEntry,
  LibraryChangeListStatus,
} from '../../../../shared/validation/LibraryChange';

export interface ProposeOutcome {
  changeId: number;
  replacedChangeId: number | null;
  replacedAuthors: Array<string>;
  textNote: { how: 'editsOnPending' | 'wholeTextOverEdit'; field: string } | null;
  foldedInto: number | null;
  authors: Array<string>;
}

export interface LibraryChangeOps {
  proposeLibraryChange: (proposal: LibraryToolProposal) => Promise<ProposeOutcome>;
  proposeLibraryDelete: (proposal: LibraryDeleteProposal) => Promise<ProposeOutcome>;
  listLibraryChanges: (
    status: LibraryChangeListStatus,
  ) => Promise<{ entries: Array<LibraryChangeEntry>; more: boolean }>;
  readLibraryChange: (target: ChangeTarget) => Promise<Array<LibraryChangeDetail>>;
  withdrawLibraryChange: (changeId: number) => Promise<LibraryChangeDetail>;
  releaseLibraryChange: (changeId: number) => Promise<LibraryChangeDetail>;
}
