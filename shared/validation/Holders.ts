export type HolderQuery =
  | { kind: 'tool'; name: string }
  | { kind: 'mcpServer'; name: string }
  | { kind: 'sshLevel'; level: 'observe' | 'admin' };

export type HoldersAnswer =
  { ok: true; agents: Array<{ agentId: number; name: string }> } | { ok: false; refusal: string };
