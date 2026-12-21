export const TRIGGERS_WRITING_OTHER_TABLES: Record<string, { on: string; writes: Array<string> }> =
  {
    tasks_end_ssh_access: { on: 'tasks', writes: ['sshAccess'] },
    boardPlans_end_ssh_access: { on: 'boardPlans', writes: ['sshAccess'] },
    projects_delete_their_notes: { on: 'projects', writes: ['notes'] },
  };

export const TRIGGERS_WRITING_ONLY_THEIR_OWN_TABLE: Array<string> = [
  'agents_reset_token_counts',
  'notes_reset_token_counts',
  'rules_reset_token_counts',
  'runbooks_reset_token_counts',
];

export const tablesWrittenByTriggersOn = (table: string): Array<string> =>
  Object.values(TRIGGERS_WRITING_OTHER_TABLES).flatMap((trigger) =>
    trigger.on === table ? trigger.writes : [],
  );
