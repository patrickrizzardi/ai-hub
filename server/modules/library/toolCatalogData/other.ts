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
  mcp__hub__api_drive: {
    category: 'browser',
    label: 'API Drive',
    description:
      "Sends HTTP requests to the app in the session's sandbox and records them as a one-screen scoreboard proof, each with the status the agent expected",
    useFor: "use for proving a backend change with recorded requests to the sandbox's app",
    lookAlikes: [],
  },
  mcp__hub__browser_start_drive: {
    category: 'browser',
    label: 'Browser Start Drive',
    description:
      "Opens the session's browser drive, or sets its pull request, so the hub records the app the agent booted in its sandbox",
    useFor: 'use for starting a recorded browser drive for a pull request',
    lookAlikes: [{ notFor: 'opening a page', instead: ['browser_navigate'] }],
  },
  mcp__hub__browser_navigate: {
    category: 'browser',
    label: 'Browser Navigate',
    description:
      "Opens a URL of the app in the sandbox in the drive's browser and waits for it to settle",
    useFor: "use for opening a page of the sandbox's app in the recorded browser",
    lookAlikes: [{ notFor: 'recording a pull request', instead: ['browser_start_drive'] }],
  },
  mcp__hub__browser_snapshot: {
    category: 'browser',
    label: 'Browser Snapshot',
    description: "Reads the drive's page as an accessibility tree: roles and accessible names",
    useFor: "use for reading the recorded browser's page as text",
    lookAlikes: [{ notFor: 'how the page looks', instead: ['browser_screenshot'] }],
  },
  mcp__hub__browser_click: {
    category: 'browser',
    label: 'Browser Click',
    description: 'Clicks the one element with a given role and accessible name in the drive',
    useFor: 'use for clicking one element of the recorded browser',
    lookAlikes: [
      { notFor: 'typing text', instead: ['browser_type'] },
      { notFor: 'a whole proof', instead: ['browser_run_script'] },
    ],
  },
  mcp__hub__browser_type: {
    category: 'browser',
    label: 'Browser Type',
    description: 'Fills the one field with a given role and accessible name in the drive',
    useFor: 'use for typing into one field of the recorded browser',
    lookAlikes: [
      { notFor: 'clicking', instead: ['browser_click'] },
      { notFor: 'a whole proof', instead: ['browser_run_script'] },
    ],
  },
  mcp__hub__browser_run_script: {
    category: 'browser',
    label: 'Browser Run Script',
    description:
      "Runs a list of steps in a fresh browser drive at human pace, in one call, and stores the take as the pull request's proof",
    useFor: 'use for a recorded UI proof as one scripted run',
    lookAlikes: [{ notFor: 'one action', instead: ['browser_click', 'browser_type'] }],
  },
  mcp__hub__browser_screenshot: {
    category: 'browser',
    label: 'Browser Screenshot',
    description: "Takes a screenshot of the drive's page, kept in the hub's recording of the drive",
    useFor: "use for a screenshot of the recorded browser's page",
    lookAlikes: [{ notFor: "reading the page's text", instead: ['browser_snapshot'] }],
  },
  mcp__hub__browser_end_drive: {
    category: 'browser',
    label: 'Browser End Drive',
    description:
      'Ends the browser drive and has the hub store its video and screenshots as a proof artifact',
    useFor: "use for ending the session's browser drive and storing its recording",
    lookAlikes: [],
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
