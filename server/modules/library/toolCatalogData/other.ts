import type { MapEntry, PickerEntry } from './types';

// The hub suggestion, services and SSH tools.
export const OTHER_TOOLS = {
  mcp__hub__suggest_hub_change: {
    category: 'hubSuggestions',
    label: 'Hub Suggest Change',
    description:
      "Tells the owner what change the hub's own code needs: a missing tool or feature, a bug, or a wrong tool description (not agent access, definitions, rules or runbooks); up to 5 open at a time, read on the Lessons page's Hub suggestions tab",
    useFor: "use for changes the hub's code needs",
    lookAlikes: [
      { notFor: 'a bug in the project', instead: ['issue_create'] },
      { notFor: 'agent setup', instead: ['record_lesson'] },
    ],
  },
  mcp__hub__services_status: {
    category: 'services',
    label: 'Services Status',
    description:
      "Shows the databases and caches the session's project attaches: state, databases, variable names and failures, never a password",
    useFor: "use for a look at the project's databases and caches",
    lookAlikes: [{ notFor: 'starting them', instead: ['services_start'] }],
  },
  mcp__hub__services_start: {
    category: 'services',
    label: 'Services Start',
    description:
      "Starts the session's project's stopped or failed services and waits for them; stops, wipes and attaching stay with the owner",
    useFor: 'use for starting stopped or failed services',
    lookAlikes: [{ notFor: 'a look', instead: ['services_status'] }],
  },
  mcp__hub__toolchain_request: {
    category: 'services',
    useFor: 'use for asking for a toolchain the image lacks',
    lookAlikes: [{ notFor: 'project dependencies', instead: ['Bash'] }],
  },
  mcp__hub__ssh: {
    category: 'shell',
    useFor: "use for commands on the owner's server",
    lookAlikes: [
      { notFor: 'read-only probes', instead: ['ssh_probe'] },
      { notFor: 'file copy', instead: ['ssh_fetch'] },
      { notFor: 'your sandbox', instead: ['Bash'] },
    ],
  },
  mcp__hub__ssh_probe: {
    category: 'shell',
    useFor: "use for fixed read-only probes on the owner's server",
    lookAlikes: [{ notFor: 'any command', instead: ['ssh'] }],
  },
  mcp__hub__ssh_fetch: {
    category: 'shell',
    useFor: "use for copying a file off the owner's server",
    lookAlikes: [{ notFor: 'running a command', instead: ['ssh'] }],
  },
  mcp__hub__ssh_access_request: {
    category: 'shell',
    useFor: 'use for asking the owner for SSH access',
    lookAlikes: [],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
