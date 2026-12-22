export const sessionKeys = {
  all: ['sessions'] as const,
  list: ['sessions', 'list'] as const,
  running: ['sessions', 'running'] as const,
  roots: ['sessions', 'roots'] as const,
  leads: ['sessions', 'leads'] as const,
  projectLeads: (projectId: number) => ['sessions', 'leads', projectId] as const,
  byIds: ['sessions', 'byIds'] as const,
  byIdsChunk: (withAncestors: boolean, ids: ReadonlyArray<string>) =>
    ['sessions', 'byIds', withAncestors, ids.join(',')] as const,
  session: (id: string) => ['sessions', 'one', id] as const,
  tree: (id: string) => ['sessions', 'tree', id] as const,
  trees: ['sessions', 'tree'] as const,
  transcript: (id: string) => ['sessions', 'transcript', id] as const,
  images: (id: string) => ['sessions', 'images', id] as const,
  files: (id: string) => ['sessions', 'files', id] as const,
  fileStored: (fileId: string) => ['sessions', 'file-stored', fileId] as const,
  questions: (id: string) => ['sessions', 'questions', id] as const,
  reactions: (id: string) => ['sessions', 'reactions', id] as const,
  walkthroughs: (id: string) => ['sessions', 'walkthroughs', id] as const,
  handoverReceivers: (id: string) => ['sessions', 'handover-receivers', id] as const,
};

export const socketKeptSessionReads: ReadonlyArray<ReadonlyArray<string>> = [
  sessionKeys.list,
  sessionKeys.running,
  sessionKeys.roots,
  sessionKeys.leads,
  sessionKeys.byIds,
];
