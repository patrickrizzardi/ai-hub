import type {
  AgentChangeFields,
  LibraryChangeDetail,
  RuleChangeFields,
  RunbookChangeFields,
} from '@shared/validation/LibraryChange';
import { expect, test } from 'bun:test';

import type { FieldChange } from './changedFields';
import { changedFields, newItemFields, textChange, widenedBy } from './changedFields';

const agent = (over: Partial<AgentChangeFields> = {}): AgentChangeFields => ({
  name: 'Doc Reviewer',
  description: 'Checks docs',
  definition: 'You review docs.',
  defaultModel: 'opus',
  defaultEffort: 'high',
  tools: ['Read', 'Grep'],
  roleIds: [],
  ruleIds: [],
  runbookIds: [],
  projectIds: [],
  mcpServerIds: [],
  excludedRuleIds: [],
  excludedRunbookIds: [],
  defaultWatch: 'task',
  boardScope: 'reach',
  ...over,
});

const entry = {
  id: 1,
  targetId: 7,
  targetName: 'Doc Reviewer',
  proposerAgentId: 2,
  proposerAgentName: 'Agent Author',
  proposerSessionId: null,
  reason: 'why',
  status: 'pending' as const,
  changedFields: [],
  decisionNote: null,
  applyError: null,
  createdAt: '2026-10-30T12:00:00.000Z',
  revisedAt: '2026-10-30T12:00:00.000Z',
  updated: false,
  decidedAt: null,
  replacedById: null,
  inChat: false,
  held: false,
  stale: false,
  blocker: null,
  authors: [],
  clash: null,
  impact: null,
};

const agentUpdate = (
  base: AgentChangeFields,
  proposed: AgentChangeFields,
): LibraryChangeDetail => ({
  ...entry,
  kind: 'agent',
  operation: 'update',
  base,
  proposed,
  current: base,
});

const ruleUpdate = (base: RuleChangeFields, proposed: RuleChangeFields): LibraryChangeDetail => ({
  ...entry,
  kind: 'rule',
  operation: 'update',
  base,
  proposed,
  current: base,
});

const runbookCreate = (proposed: RunbookChangeFields): LibraryChangeDetail => ({
  ...entry,
  kind: 'runbook',
  operation: 'create',
  targetId: null,
  base: null,
  proposed,
  current: null,
});

const labels = (changes: ReadonlyArray<FieldChange>): Array<string> =>
  changes.map((change) => change.label);

const names = (field: string, id: number): string => `${field}-${id}`;

// Bug: the owner approves an agent that quietly gained a tool or a project, because the change
// looked like a wording tweak: a tool added is not marked, or the "Permissions widened" box is
// missing. Tier: High (permissions; a pure function behind the approval).
test('tools added and removed are marked on the side they belong to, and only the added ones widen', () => {
  const changes = changedFields(
    agentUpdate(
      agent({ tools: ['Read', 'WebSearch'] }),
      agent({ tools: ['Read', 'Bash', 'Edit'] }),
    ),
  );
  const [tools] = changes;
  expect(labels(changes)).toEqual(['Tools']);
  expect(tools?.shape === 'list' && tools.before).toEqual([
    { label: 'Read', mark: null },
    { label: 'WebSearch', mark: 'del' },
  ]);
  expect(tools?.shape === 'list' && tools.after).toEqual([
    { label: 'Read', mark: null },
    { label: 'Bash', mark: 'add' },
    { label: 'Edit', mark: 'add' },
  ]);
  expect(widenedBy(changes)).toEqual(['Bash', 'Edit']);
});

// Bug: a project handed to an agent (somewhere it can work) is shown as a plain id change, with
// no warning and no project name. Tier: High (permissions).
test('a project gained is named and widens, and a role gained does not', () => {
  const base = agent();
  const changes = changedFields(agentUpdate(base, agent({ projectIds: [3], roleIds: [9] })), names);
  expect(labels(changes)).toEqual(['Roles', 'Projects']);
  expect(widenedBy(changes)).toEqual(['project projectIds-3']);
});

// Bug: write_agent's mcpServerIds is left out of the table, so the owner approves an agent gaining a
// remote server (tools that act outside the hub) without seeing it, or sees bare ids. Tier: High
// (permissions).
test('an MCP server gained is named and widens, and one removed widens nothing', () => {
  const gained = changedFields(agentUpdate(agent(), agent({ mcpServerIds: [4] })), names);
  expect(labels(gained)).toEqual(['MCP servers']);
  expect(widenedBy(gained)).toEqual(['MCP server mcpServerIds-4']);
  const removed = changedFields(agentUpdate(agent({ mcpServerIds: [4] }), agent()), names);
  expect(labels(removed)).toEqual(['MCP servers']);
  expect(widenedBy(removed)).toEqual([]);
});

// Bug: taking permissions away is reported as widening them, which teaches the owner to ignore
// the warning. Tier: High (permissions).
test('a tool or project removed widens nothing', () => {
  const changes = changedFields(
    agentUpdate(agent({ tools: ['Read', 'Bash'], projectIds: [3] }), agent({ tools: ['Read'] })),
  );
  expect(labels(changes)).toEqual(['Tools', 'Projects']);
  expect(widenedBy(changes)).toEqual([]);
});

// Bug: the table lists fields the proposal leaves alone, burying the one that changed; or a
// field changed from set to empty (a description cleared) shows nothing. Tier: High (pure function).
test('only fields that differ are listed, and a cleared description shows as a change', () => {
  const changes = changedFields(
    agentUpdate(agent({ definition: 'one' }), agent({ definition: 'two', description: null })),
  );
  expect(labels(changes)).toEqual(['Description']);
  expect(changes[0]).toMatchObject({ shape: 'text', before: 'Checks docs', after: null });
});

// Bug: a proposal widening an agent's boardScope shows nothing in the table, so the owner approves
// a change he cannot see. Tier: High (permissions; a pure function).
test('a changed default watch and board scope are listed as plain values', () => {
  const changes = changedFields(
    agentUpdate(agent(), agent({ defaultWatch: 'plan', boardScope: 'all' })),
  );
  expect(labels(changes)).toEqual(['Default watch', 'Read access']);
  expect(changes[1]).toMatchObject({ shape: 'text', before: 'reach', after: 'all' });
});

// Bug: a rule moved from always-on to glob-triggered shows only a trigger word, hiding the globs
// that decide when it loads; or a rule's roles changed (which agents get it) not shown, or shown
// as ids. Tier: High (pure function).
test('a rule trigger change lists the trigger and its globs as two fields, and roles by name', () => {
  const rule = (trigger: RuleChangeFields['trigger']): RuleChangeFields => ({
    name: 'Tests',
    description: 'd',
    content: 'c',
    trigger,
    roleIds: [],
  });
  const changes = changedFields(
    ruleUpdate(rule({ by: 'ALWAYS' }), rule({ by: 'GLOB', globs: ['**/*.test.ts'] })),
  );
  expect(labels(changes)).toEqual(['Trigger', 'Globs']);
  expect(changes[0]).toMatchObject({ before: 'ALWAYS', after: 'GLOB', mono: true });
  expect(changes[1]).toMatchObject({
    shape: 'list',
    after: [{ label: '**/*.test.ts', mark: 'add' }],
  });
  // A rule's roles decide which agents get it, so a role swap is a row of its own, by name.
  const roles = changedFields(
    ruleUpdate(
      { ...rule({ by: 'ALWAYS' }), roleIds: [1, 2] },
      { ...rule({ by: 'ALWAYS' }), roleIds: [2, 3] },
    ),
    names,
  );
  expect(roles).toMatchObject([
    {
      label: 'Roles',
      before: [
        { label: 'roleIds-1', mark: 'del' },
        { label: 'roleIds-2', mark: null },
      ],
      after: [
        { label: 'roleIds-2', mark: null },
        { label: 'roleIds-3', mark: 'add' },
      ],
    },
  ]);
});

// Bug: a change that only moves a rule between projects, or between a project and global (which
// changes every session that gets it), shows an empty table; or the move is shown as an id; or a
// request filed before items had projects reads as a move. Tier: High (pure function behind an
// approval).
test('a move between projects, or to and from global, is a Project row by name', () => {
  const rule = (projectId?: number | null): RuleChangeFields => ({
    name: 'Tests',
    description: 'd',
    content: 'c',
    trigger: { by: 'ALWAYS' },
    roleIds: [],
    ...(projectId === undefined ? {} : { projectId }),
  });
  const moved = (from?: number | null, to?: number | null): Array<FieldChange> =>
    changedFields(ruleUpdate(rule(from), rule(to)), names);
  expect(moved(1, 2)).toMatchObject([
    { label: 'Project', before: 'projectIds-1', after: 'projectIds-2' },
  ]);
  expect(moved(null, 3)).toMatchObject([
    { label: 'Project', before: 'Global', after: 'projectIds-3' },
  ]);
  expect(moved(3, null)).toMatchObject([
    { label: 'Project', before: 'projectIds-3', after: 'Global' },
  ]);
  expect(moved(undefined, null)).toEqual([]);
  expect(moved(2, 2)).toEqual([]);
  // a new item names its project; a new global one has no Project row
  const created = (projectId: number | null): Array<string> =>
    labels(
      newItemFields(
        runbookCreate({ name: 'n', description: '', content: 'c', roleIds: [], projectId }),
        names,
      ),
    );
  expect(created(4)).toEqual(['Name', 'Project']);
  expect(created(null)).toEqual(['Name']);
});

// Bug: a new runbook's table repeats empty fields, or its long text is missing from the diff
// (a create must show all of its content as added); a role, which has no text, shown with an empty
// diff or without its name; a project change listing its unchanged name as a changed field, or
// shown with an empty diff. Tier: High (pure function).
test('a create lists what the new item has, and its whole text as added', () => {
  const detail = runbookCreate({
    name: 'Close out a plan',
    description: 'Finish a plan.',
    content: '# Close out\n1. Run the exit tests.',
    roleIds: [4],
  });
  const fields = newItemFields(detail, names);
  expect(labels(fields)).toEqual(['Name', 'Description', 'Roles']);
  expect(fields[2]).toMatchObject({ shape: 'list', after: [{ label: 'roleIds-4', mark: 'add' }] });
  expect(textChange(detail)).toEqual({
    label: 'Content',
    before: '',
    after: '# Close out\n1. Run the exit tests.',
  });
  // A role has only its name: a rename is one Name row and no text diff.
  const rename: LibraryChangeDetail = {
    ...entry,
    kind: 'role',
    operation: 'update',
    base: { name: 'qa' },
    proposed: { name: 'Testers' },
    current: { name: 'qa' },
  };
  expect(changedFields(rename)).toMatchObject([{ label: 'Name', before: 'qa', after: 'Testers' }]);
  expect(textChange(rename)).toEqual({ label: '', before: '', after: '' });
  // A project's first description is one Description row from nothing; its name, carried along
  // unchanged to say which project it is, is never a row, and there is no text diff.
  const described: LibraryChangeDetail = {
    ...entry,
    kind: 'project',
    operation: 'update',
    base: { name: 'site', description: '' },
    proposed: { name: 'site', description: 'The marketing site' },
    current: { name: 'site', description: '' },
  };
  expect(changedFields(described)).toEqual([
    {
      shape: 'text',
      key: 'description',
      label: 'Description',
      mono: false,
      before: '',
      after: 'The marketing site',
    },
  ]);
  expect(textChange(described)).toEqual({ label: '', before: '', after: '' });
});
