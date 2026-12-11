/*
 * The tag names the hub, and the CLI that carries its messages, use to mark trusted text: one
 * list, so the code that builds a block and the code that keeps untrusted text from forging one
 * read the same names. A builder takes its tag from here, never writes the name again, and a
 * marker added to this list is neutralised in note bodies at once (notes/promptText.ts
 * neutralizePromptTags). Leaf module: it imports nothing, so any builder can import it.
 */
export const PROMPT_TAGS = {
  // system prompt parts (claude/platformPrompt.ts wrapPart)
  agentDefinition: 'agent-definition', // AGENT_TAG, platformPrompt.ts
  midTurnMessages: 'mid-turn-messages', // hub block, platformPrompt.ts HUB_BLOCK_TAGS
  writingForTheOwner: 'writing-for-the-owner', // hub block, platformPrompt.ts HUB_BLOCK_TAGS
  verification: 'verification', // hub block, platformPrompt.ts HUB_BLOCK_TAGS
  toolchains: 'toolchains', // hub block, platformPrompt.ts HUB_BLOCK_TAGS
  shellWaiting: 'shell-waiting', // hub block, platformPrompt.ts HUB_BLOCK_TAGS
  mcpServers: 'mcp-servers', // hub block, platformPrompt.ts HUB_BLOCK_TAGS
  gitTools: 'git-tools', // hub block, toolGroups/gitBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  sshTools: 'ssh-tools', // hub block, toolGroups/sshBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  agentTools: 'agent-tools', // hub block, toolGroups/agentsBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  libraryTools: 'library-tools', // hub block, toolGroups/libraryBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  noteTools: 'note-tools', // hub block, toolGroups/noteBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  artifactTools: 'artifact-tools', // hub block, toolGroups/artifactBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  browserTools: 'browser-tools', // hub block, toolGroups/browserBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  fileTools: 'file-tools', // hub block, toolGroups/fileBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  boardTools: 'board-tools', // hub block, toolGroups/boardBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  planningTools: 'planning-tools', // hub block, toolGroups/planningBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  lessonTools: 'lesson-tools', // hub block, toolGroups/lessonBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  ownerDecisionTools: 'owner-decision-tools', // hub block, toolGroups/ownerDecisionBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  schedulerTools: 'scheduler-tools', // hub block, toolGroups/schedulerBlock.ts, platformPrompt.ts HUB_BLOCK_TAGS
  toolMap: 'tool-map', // hub block, toolGroups/toolMap.ts, platformPrompt.ts HUB_BLOCK_TAGS
  runbooks: 'runbooks', // context/runbookIndex.ts
  alwaysRules: 'always-rules', // context/alwaysRules.ts
  notes: 'notes', // context/noteIndex.ts and the relevance block, context/relevanceNotes.ts
  sharedNotes: 'shared_notes', // context/noteIndex.ts and context/relevanceNotes.ts
  // the org chart blocks (context/lineContext.ts BLOCKS)
  reportsTo: 'reports-to',
  chainOfCommand: 'chain-of-command',
  canDispatch: 'can-dispatch',
  backBriefsToApprove: 'back-briefs-to-approve',
  canConsult: 'can-consult',
  canAsk: 'can-ask',
  yourBackBrief: 'your-back-brief',
  questionsFromAgents: 'questions-from-agents',
  closingReply: 'closing-reply',
  canObserve: 'can-observe',
  // blocks appended to a user message
  rules: 'rules', // relevance rules, context/relevanceRules.ts
  libraryUpdate: 'library-update', // context/libraryNote.ts
  hubMessage: 'hub-message', // sessions/hubMessage.ts, also named by claude/tools/*.ts
  hubNote: 'hub-note', // sessions/interruptNote.ts
  // the CLI's own wrappers: the hub reads them (sessions/transcript.ts TASK_NOTIFICATION) or names
  // them to the agent (platformPrompt.ts midTurnMessages), and the model treats both as trusted
  taskNotification: 'task-notification',
  systemReminder: 'system-reminder',
} as const;

export type PromptTag = (typeof PROMPT_TAGS)[keyof typeof PROMPT_TAGS];

export const PROMPT_TAG_NAMES: ReadonlyArray<PromptTag> = Object.values(PROMPT_TAGS);
