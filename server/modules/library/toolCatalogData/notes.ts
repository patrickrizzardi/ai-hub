import type { MapEntry, PickerEntry } from './types';

// The note tools.
export const NOTE_TOOLS = {
  mcp__hub__propose_notes_cleanup: {
    category: 'notes',
    label: 'Propose Notes Cleanup',
    description:
      "Proposes archiving, merging or narrowing the notes the agent loads, for the owner to approve; served only in a notes cleanup session the owner starts, never granted by the agent's tool list",
    useFor: 'use for a notes cleanup batch for the owner to approve',
    lookAlikes: [{ notFor: 'one note of yours', instead: ['delete_note'] }],
  },
  mcp__hub__read_archived_notes: {
    category: 'notes',
    label: 'Read Archived Notes',
    description:
      "Lists and reads the agent's own archived notes of its project and the global ones; the live note tools every agent has do not reach them",
    useFor: 'use for your archived notes',
    lookAlikes: [{ notFor: 'live notes', instead: ['read_note'] }],
  },
  mcp__hub__create_note: {
    category: 'notes',
    useFor: 'use for knowledge only agents need',
    lookAlikes: [
      { notFor: 'output the owner marks up', instead: ['artifact_create'] },
      { notFor: 'anything people read', instead: ['Write'] },
    ],
  },
  mcp__hub__update_note: {
    category: 'notes',
    useFor: 'use for correcting one of your own notes',
    lookAlikes: [{ notFor: 'retiring it', instead: ['delete_note'] }],
  },
  mcp__hub__delete_note: {
    category: 'notes',
    useFor: 'use for retiring one of your own notes',
    lookAlikes: [
      { notFor: 'correcting it', instead: ['update_note'] },
      { notFor: 'a cleanup batch', instead: ['propose_notes_cleanup'] },
    ],
  },
  mcp__hub__read_note: {
    category: 'notes',
    useFor: "use for one note's whole body",
    lookAlikes: [
      { notFor: 'all titles', instead: ['list_notes'] },
      { notFor: 'archived notes', instead: ['read_archived_notes'] },
    ],
  },
  mcp__hub__list_notes: {
    category: 'notes',
    useFor: 'use for the titles of every note you can see',
    lookAlikes: [{ notFor: 'one body', instead: ['read_note'] }],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
