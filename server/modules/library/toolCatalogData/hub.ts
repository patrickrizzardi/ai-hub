import type { MapEntry, PickerEntry } from './types';

export const HUB_TOOLS = {
  mcp__hub__dispatch_agent: {
    category: 'hub',
    label: 'Org Dispatch',
    description: 'Starts another agent on a task in a project',
    useFor: 'use for handing over work or a message',
    lookAlikes: [
      { notFor: 'questions', instead: ['consult_agent'] },
      { notFor: 'answers', instead: ['answer_agent'] },
      { notFor: 'releasing holds', instead: ['resume_agent'] },
    ],
  },
  mcp__hub__list_agents: {
    category: 'hub',
    label: 'Org List',
    description: 'Lists the agents this one may dispatch, with what each is for and its projects',
    useFor: 'use for the agents you may dispatch',
    lookAlikes: [
      { notFor: 'any agent whole', instead: ['read_agent'] },
      { notFor: 'the org chart', instead: ['view_org'] },
    ],
  },
  mcp__hub__find_holders: {
    category: 'hub',
    label: 'Org Find Holders',
    description:
      'Finds the agents this one may dispatch that have a tool, MCP server or SSH access',
    useFor: 'use for who has a tool, MCP server or SSH access you lack',
    lookAlikes: [],
  },
  mcp__hub__wait_for_agents: {
    category: 'hub',
    label: 'Org Wait',
    description: 'Waits for dispatched agents to finish and returns their results',
    useFor: 'use for blocking until agents report',
    lookAlikes: [
      { notFor: 'a quick look', instead: ['agent_status'] },
      { notFor: 'CI checks', instead: ['wait_for_checks'] },
      { notFor: 'card changes', instead: ['watch'] },
    ],
  },
  mcp__hub__agent_status: {
    category: 'hub',
    label: 'Org Status',
    description: 'Checks how a dispatched agent is doing',
    useFor: 'use for a look at a dispatched agent without waiting',
    lookAlikes: [{ notFor: 'waiting and collecting', instead: ['wait_for_agents'] }],
  },
  mcp__hub__kill_agent: {
    category: 'hub',
    label: 'Org Kill',
    description:
      'Kills a dispatched agent and every agent below it: their runs and unread messages are dropped, no report goes up',
    useFor: "use for dropping a dispatched agent's work for good",
    lookAlikes: [
      { notFor: 'interrupting and keeping messages', instead: ['stop_agent'] },
      { notFor: 'pausing', instead: ['pause_agent'] },
    ],
  },
  mcp__hub__stop_agent: {
    category: 'hub',
    label: 'Org Stop',
    description:
      'Interrupts a dispatched agent and every agent below it now and holds them; what waits is kept',
    useFor: 'use for interrupting an agent now, keeping messages',
    lookAlikes: [
      { notFor: 'dropping its work', instead: ['kill_agent'] },
      { notFor: 'letting the call finish', instead: ['pause_agent'] },
    ],
  },
  mcp__hub__pause_agent: {
    category: 'hub',
    label: 'Org Pause',
    description:
      'Holds a dispatched agent and every agent below it once their running tool call finishes, losing nothing',
    useFor: 'use for holding an agent once its running call finishes',
    lookAlikes: [
      { notFor: 'interrupting now', instead: ['stop_agent'] },
      { notFor: 'dropping its work', instead: ['kill_agent'] },
    ],
  },
  mcp__hub__resume_agent: {
    category: 'hub',
    label: 'Org Resume',
    description:
      'Releases an agent hold on a dispatched agent and the agents below it; an owner hold stands',
    useFor: 'use for releasing a hold on a dispatched agent',
    lookAlikes: [{ notFor: 'sending a message', instead: ['dispatch_agent'] }],
  },
  mcp__hub__answer_agent: {
    category: 'hub',
    label: 'Org Answer',
    description: 'Answers a question a dispatched agent asked',
    useFor: 'use for answering a question a dispatched agent asked',
    lookAlikes: [{ notFor: 'new work or a correction', instead: ['dispatch_agent'] }],
  },
  mcp__hub__ask_agent: {
    category: 'hub',
    label: 'Org Ask',
    description: 'Asks the agent that dispatched this one a question',
    useFor: 'use for a blocking question to your dispatcher',
    lookAlikes: [
      { notFor: 'the owner', instead: ['ask_user_question'] },
      { notFor: 'a restatement', instead: ['report_understanding'] },
    ],
  },
  mcp__hub__ask_user_question: {
    category: 'hub',
    label: 'Hub Ask Owner',
    description:
      'Asks you a question in its own session and waits for your answer; only for an agent you talk to directly',
    useFor: "use for a choice needing the owner's answer now",
    lookAlikes: [
      { notFor: 'your dispatcher', instead: ['ask_agent'] },
      { notFor: 'steps', instead: ['stepper'] },
    ],
  },
  mcp__hub__stepper: {
    category: 'hub',
    label: 'Hub Stepper',
    description:
      'Leads you through a setup or a fix one step at a time in its own chat, with Done, Skip, Back and Stuck presses; only for an agent you talk to directly',
    useFor: 'use for leading the owner through steps one at a time',
    lookAlikes: [{ notFor: 'one question', instead: ['ask_user_question'] }],
  },
  mcp__hub__consult_agent: {
    category: 'hub',
    label: 'Org Consult',
    description: 'Asks another agent a read-only question',
    useFor: 'use for a read-only question to another agent',
    lookAlikes: [{ notFor: 'handing over work', instead: ['dispatch_agent'] }],
  },
  mcp__hub__change_project: {
    category: 'hub',
    label: 'Hub Change Project',
    description:
      "Moves this agent's own session to another project attached to it (by hand or through its org group), or to no project, and the hub restarts its step there",
    useFor: 'use for moving your own session to another project',
    lookAlikes: [{ notFor: 'listing projects', instead: ['list_projects'] }],
  },
  mcp__hub__artifact_create: {
    category: 'hub',
    useFor: 'use for pages the owner views and marks up',
    lookAlikes: [
      { notFor: 'agent-only knowledge', instead: ['create_note'] },
      { notFor: 'chat files', instead: ['share_file', 'share_image'] },
    ],
  },
  mcp__hub__artifact_read: {
    category: 'hub',
    useFor: "use for the owner's marks and comments on an artifact",
    lookAlikes: [],
  },
  mcp__hub__artifact_update: {
    category: 'hub',
    useFor: 'use for a new version of an existing artifact',
    lookAlikes: [],
  },
  mcp__hub__share_file: {
    category: 'hub',
    useFor: 'use for a document in chat',
    lookAlikes: [
      { notFor: 'a picture', instead: ['share_image'] },
      { notFor: 'passing one up', instead: ['forward_file'] },
      { notFor: 'marked-up pages', instead: ['artifact_create'] },
    ],
  },
  mcp__hub__share_image: {
    category: 'hub',
    useFor: 'use for a picture in chat',
    lookAlikes: [
      { notFor: 'a document', instead: ['share_file'] },
      { notFor: 'passing one up', instead: ['forward_image'] },
      { notFor: 'marked-up pages', instead: ['artifact_create'] },
    ],
  },
  mcp__hub__forward_file: {
    category: 'hub',
    useFor: 'use for passing a file you were given up the chain',
    lookAlikes: [{ notFor: 'your own file in chat', instead: ['share_file'] }],
  },
  mcp__hub__forward_image: {
    category: 'hub',
    useFor: 'use for passing an image you were given up the chain',
    lookAlikes: [{ notFor: 'your own image in chat', instead: ['share_image'] }],
  },
  mcp__hub__suggest: {
    category: 'hub',
    label: 'Org Suggest',
    description: 'Sends a suggestion into a session of an agent this one observes',
    useFor: 'use for a suggestion into a session you observe',
    lookAlikes: [],
  },
  mcp__hub__hand_off: {
    category: 'hub',
    useFor: 'use for replacing yourself when your context is too full',
    lookAlikes: [{ notFor: 'finished work', insteadText: 'your closing reply' }],
  },
} satisfies Record<string, MapEntry | PickerEntry>;
