import type { PickerEntry } from './types';

// The SDK's tools an agent can be given.
export const BUILTIN_TOOLS = {
  Read: {
    category: 'files',
    label: 'Read',
    description: 'Reads a file from the workspace',
    useFor: 'use for files in your working folder',
    lookAlikes: [
      { notFor: 'committed files at any ref', instead: ['git_read'] },
      { notFor: 'cited code', instead: ['recon'] },
    ],
  },
  Write: {
    category: 'files',
    label: 'Write',
    description: 'Creates or overwrites a file',
    useFor: 'use for creating or replacing a whole file',
    lookAlikes: [
      { notFor: 'part of a file', instead: ['Edit'], onlyIfHeld: true },
      { notFor: 'agent-only knowledge', instead: ['create_note'] },
    ],
  },
  Edit: {
    category: 'files',
    label: 'Edit',
    description: 'Replaces exact text in a file',
    useFor: 'use for changing part of a file',
    lookAlikes: [{ notFor: 'a whole new file', instead: ['Write'] }],
  },
  Glob: {
    category: 'files',
    label: 'Glob',
    description: 'Finds files by name pattern',
    useFor: 'use for finding files by name pattern',
    lookAlikes: [{ notFor: 'running commands', instead: ['Bash'] }],
  },
  Grep: {
    category: 'files',
    label: 'Grep',
    description: 'Searches file contents',
    useFor: 'use for searching file contents',
    lookAlikes: [{ notFor: 'running commands', instead: ['Bash'] }],
  },
  Bash: {
    category: 'shell',
    label: 'Bash',
    description: 'Runs a shell command in the workspace',
    useFor: 'use for commands in your sandbox',
    lookAlikes: [
      { notFor: 'file search', instead: ['Grep', 'Glob'], onlyIfHeld: true },
      { notFor: "the owner's server", instead: ['ssh'] },
      { notFor: 'toolchains', instead: ['toolchain_request'] },
    ],
  },
  WebFetch: {
    category: 'web',
    label: 'WebFetch',
    description: 'Fetches a web page and reads it',
    useFor: 'use for reading a known URL',
    lookAlikes: [{ notFor: 'finding pages', instead: ['WebSearch'] }],
  },
  WebSearch: {
    category: 'web',
    label: 'WebSearch',
    description: 'Searches the web',
    useFor: 'use for finding pages on the web',
    lookAlikes: [{ notFor: 'a known URL', instead: ['WebFetch'] }],
  },
  TodoWrite: {
    category: 'work',
    label: 'TodoWrite',
    description: 'Keeps a task list while working',
    useFor: "use for your own run's checklist",
    lookAlikes: [{ notFor: 'a card others see', instead: ['create_task'] }],
  },
  NotebookEdit: {
    category: 'work',
    label: 'NotebookEdit',
    description: 'Edits cells of a Jupyter notebook',
    useFor: 'use for editing cells of a Jupyter notebook',
    lookAlikes: [],
  },
} satisfies Record<string, PickerEntry>;
