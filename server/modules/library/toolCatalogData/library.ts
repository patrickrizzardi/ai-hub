import type { MapEntry, PickerEntry } from './types';

// The Library tools: reading the org, writing and deleting items, library changes.
export const LIBRARY_TOOLS = {
  mcp__hub__view_org: {
    category: 'library',
    label: 'Org View',
    description:
      'Reads the org chart: who may dispatch and consult whom, and what each agent is told',
    useFor: 'use for the org chart: dispatch and consult lines',
    lookAlikes: [
      { notFor: 'your dispatchable agents', instead: ['list_agents'] },
      { notFor: "a role's rules", instead: ['read_role'] },
    ],
  },
  mcp__hub__read_tools: {
    category: 'library',
    label: 'Library Read Tools',
    description:
      'Lists every tool the hub offers with its one-line description and how it is granted',
    useFor: 'use for every tool the hub offers and how it is granted',
    lookAlikes: [{ notFor: "one agent's grants", instead: ['read_agent'] }],
  },
  mcp__hub__read_agent: {
    category: 'library',
    label: 'Library Read Agent',
    description: "Reads the owner's agents: the list, or one agent's whole definition and settings",
    useFor: 'use for agent definitions and grants',
    lookAlikes: [
      { notFor: 'who you may dispatch', instead: ['list_agents'] },
      { notFor: 'every hub tool', instead: ['read_tools'] },
    ],
  },
  mcp__hub__list_projects: {
    category: 'library',
    label: 'Library List Projects',
    description:
      "Lists the owner's projects: each one's id, description, whether it is ready and where it lives",
    useFor: "use for listing the owner's projects",
    lookAlikes: [{ notFor: 'moving your session', instead: ['change_project'] }],
  },
  mcp__hub__read_role: {
    category: 'library',
    label: 'Library Read Role',
    description:
      "Reads the owner's roles: the list, or who holds one role and which rules and runbooks it carries",
    useFor: "use for a role's holders, rules and runbooks",
    lookAlikes: [{ notFor: 'dispatch and consult lines', instead: ['view_org'] }],
  },
  mcp__hub__read_rule: {
    category: 'library',
    label: 'Library Read Rule',
    description: "Reads the owner's rules: the list, or one rule's whole text and trigger",
    useFor: "use for the owner's rules: the list, or one whole",
    lookAlikes: [],
  },
  mcp__hub__read_runbook: {
    category: 'library',
    label: 'Library Read Runbook',
    description:
      "Reads the owner's runbooks: the list, or one runbook's whole text; a session that receives a runbook is served it without a tick",
    useFor: "use for the owner's runbooks: the list, or one whole",
    lookAlikes: [],
  },
  mcp__hub__write_agent: {
    category: 'library',
    label: 'Library Write Agent',
    description: "Proposes a new agent or a change to one; it waits for the owner's approval",
    useFor: 'use for proposing a new agent or a change',
    lookAlikes: [{ notFor: 'removing one', instead: ['delete_agent'] }],
  },
  mcp__hub__delete_agent: {
    category: 'library',
    label: 'Library Delete Agent',
    description: 'Proposes deleting an agent; nothing goes until the owner approves',
    useFor: 'use for proposing to delete an agent',
    lookAlikes: [
      { notFor: 'a change', instead: ['write_agent'] },
      { notFor: 'undoing a pending request', instead: ['withdraw_library_change'] },
    ],
  },
  mcp__hub__delete_rule: {
    category: 'library',
    label: 'Library Delete Rule',
    description: 'Proposes deleting a rule; nothing goes until the owner approves',
    useFor: 'use for proposing to delete a rule',
    lookAlikes: [
      { notFor: 'a change', instead: ['write_rule'] },
      { notFor: 'undoing a pending request', instead: ['withdraw_library_change'] },
    ],
  },
  mcp__hub__delete_runbook: {
    category: 'library',
    label: 'Library Delete Runbook',
    description: 'Proposes deleting a runbook; nothing goes until the owner approves',
    useFor: 'use for proposing to delete a runbook',
    lookAlikes: [
      { notFor: 'a change', instead: ['write_runbook'] },
      { notFor: 'undoing a pending request', instead: ['withdraw_library_change'] },
    ],
  },
  mcp__hub__delete_role: {
    category: 'library',
    label: 'Library Delete Role',
    description: 'Proposes deleting a role; nothing goes until the owner approves',
    useFor: 'use for proposing to delete a role',
    lookAlikes: [
      { notFor: 'a change', instead: ['write_role'] },
      { notFor: 'undoing a pending request', instead: ['withdraw_library_change'] },
    ],
  },
  mcp__hub__write_role: {
    category: 'library',
    label: 'Library Write Role',
    description: "Proposes a new role or a new name for one; it waits for the owner's approval",
    useFor: 'use for proposing a new role or a new name for one',
    lookAlikes: [{ notFor: 'removing one', instead: ['delete_role'] }],
  },
  mcp__hub__write_org: {
    category: 'library',
    label: 'Library Write Org Chart',
    description:
      "Proposes seats, lines and groups for the org chart, several as one request; it waits for the owner's approval",
    useFor: 'use for proposing org chart seats, lines and groups',
    lookAlikes: [],
  },
  mcp__hub__write_project: {
    category: 'library',
    label: 'Library Write Project',
    description:
      "Proposes a new one-line description for a project, nothing else; it waits for the owner's approval",
    useFor: "use for proposing a project's one-line description",
    lookAlikes: [],
  },
  mcp__hub__write_rule: {
    category: 'library',
    label: 'Library Write Rule',
    description: "Proposes a new rule or a change to one; it waits for the owner's approval",
    useFor: 'use for proposing a new rule or a change',
    lookAlikes: [{ notFor: 'removing one', instead: ['delete_rule'] }],
  },
  mcp__hub__write_runbook: {
    category: 'library',
    label: 'Library Write Runbook',
    description: "Proposes a new runbook or a change to one; it waits for the owner's approval",
    useFor: 'use for proposing a new runbook or a change',
    lookAlikes: [{ notFor: 'removing one', instead: ['delete_runbook'] }],
  },
  mcp__hub__list_library_changes: {
    category: 'library',
    label: 'Library List Changes',
    description: "Lists the agent's own Library change requests and how each stands",
    useFor: 'use for your library requests, listed',
    lookAlikes: [{ notFor: 'one whole', instead: ['read_library_change'] }],
  },
  mcp__hub__read_library_change: {
    category: 'library',
    label: 'Library Read Change',
    description:
      'Reads one Library change request whole, by its number or by the item a pending change waits on',
    useFor: 'use for one library request whole',
    lookAlikes: [{ notFor: 'the list', instead: ['list_library_changes'] }],
  },
  mcp__hub__release_library_change: {
    category: 'library',
    label: 'Library Release Change',
    description:
      "Releases a held Library change to the owner's Inbox, where the owner can approve or reject it; nothing is applied",
    useFor: 'use for releasing a held library request to the owner',
    lookAlikes: [{ notFor: 'taking back a request', instead: ['withdraw_library_change'] }],
  },
  mcp__hub__withdraw_library_change: {
    category: 'library',
    label: 'Library Withdraw Change',
    description: "Withdraws the agent's own pending Library change request",
    useFor: 'use for taking back your pending request',
    lookAlikes: [
      { notFor: 'releasing one', instead: ['release_library_change'] },
      {
        notFor: 'removing an item',
        instead: ['delete_agent', 'delete_rule', 'delete_runbook', 'delete_role'],
      },
    ],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
