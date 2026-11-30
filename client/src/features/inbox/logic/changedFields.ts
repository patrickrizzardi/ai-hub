import type {
  LibraryChangeDetail,
  LibraryChangeFields,
  LibraryChangeKind,
} from '@shared/validation/LibraryChange';

/*
 * What a change request sets differently, worked out from the request's `base` (the item as it
 * was proposed against) and `proposed` (every field the item will have), for the Inbox's table of
 * changed fields and its "Permissions widened" box. Pure functions: names for ids come in as a
 * function, so nothing here reads the Library.
 */

/** The list fields whose entries are ids of other library rows. */
export type IdField =
  | 'roleIds'
  | 'ruleIds'
  | 'runbookIds'
  | 'projectIds'
  | 'mcpServerIds'
  | 'excludedRuleIds'
  | 'excludedRunbookIds';

/** The name to show for the row `id` of an id list; a row that is gone reads as `#id`. */
export type NameOf = (field: IdField, id: number) => string;

const numbered: NameOf = (_field, id) => `#${id}`;

/** One value in a list, marked when the change adds it (in After) or takes it away (in Before). */
export interface ListEntry {
  readonly label: string;
  readonly mark: 'add' | 'del' | null;
}

export interface TextFieldChange {
  readonly shape: 'text';
  readonly key: string;
  readonly label: string;
  readonly mono: boolean;
  /** Null for a field with no value, such as an agent's missing description. */
  readonly before: string | null;
  readonly after: string | null;
}

export interface ListFieldChange {
  readonly shape: 'list';
  readonly key: string;
  readonly label: string;
  readonly mono: boolean;
  readonly before: ReadonlyArray<ListEntry>;
  readonly after: ReadonlyArray<ListEntry>;
  /** Set when gaining an entry widens what the agent may do; what to call each entry in the box. */
  readonly widens: string | null;
}

export type FieldChange = TextFieldChange | ListFieldChange;

type FieldSpec =
  | { readonly key: string; readonly label: string; readonly shape: 'text'; readonly mono?: true }
  // a rule's or runbook's project id, shown as the project's name or as global
  | { readonly key: 'projectId'; readonly label: string; readonly shape: 'project' }
  | {
      readonly key: string;
      readonly label: string;
      readonly shape: 'list';
      readonly mono?: true;
      readonly ids?: IdField;
      readonly widens?: string;
    };

const idList = (key: IdField, label: string, widens?: string): FieldSpec => ({
  key,
  label,
  shape: 'list',
  ids: key,
  ...(widens === undefined ? {} : { widens }),
});

/**
 * Which project a rule or runbook belongs to. A move between projects, or between a project and
 * global, changes which sessions get the item, so it is a row of its own.
 */
const projectField: FieldSpec = { key: 'projectId', label: 'Project', shape: 'project' };

/** What a rule's or runbook's project row says for a global item (no project). */
const GLOBAL_PROJECT = 'Global';

/**
 * A stored project id as the row shows it: the project's name, or Global for none. A request filed
 * before items had projects carries no projectId; it was about a global item.
 */
const projectName = (value: unknown, nameOf: NameOf): string =>
  typeof value === 'number' ? nameOf('projectIds', value) : GLOBAL_PROJECT;

// In the order the table lists them. A tool, a project or an MCP server gives the agent something
// to do it with or somewhere to do it, so gaining any of them widens its permissions; the other
// lists only change which text it is handed.
const specs: Record<LibraryChangeKind, ReadonlyArray<FieldSpec>> = {
  agent: [
    { key: 'name', label: 'Name', shape: 'text' },
    { key: 'description', label: 'Description', shape: 'text' },
    { key: 'defaultModel', label: 'Model', shape: 'text', mono: true },
    { key: 'defaultEffort', label: 'Effort', shape: 'text', mono: true },
    { key: 'defaultWatch', label: 'Default watch', shape: 'text', mono: true },
    { key: 'boardScope', label: 'Read access', shape: 'text', mono: true },
    { key: 'tools', label: 'Tools', shape: 'list', widens: '' },
    idList('roleIds', 'Roles'),
    idList('ruleIds', 'Rules'),
    idList('runbookIds', 'Runbooks'),
    idList('projectIds', 'Projects', 'project '),
    idList('mcpServerIds', 'MCP servers', 'MCP server '),
    idList('excludedRuleIds', 'Excluded rules'),
    idList('excludedRunbookIds', 'Excluded runbooks'),
  ],
  rule: [
    { key: 'name', label: 'Name', shape: 'text' },
    { key: 'description', label: 'Description', shape: 'text' },
    { key: 'triggerBy', label: 'Trigger', shape: 'text', mono: true },
    { key: 'globs', label: 'Globs', shape: 'list', mono: true },
    idList('roleIds', 'Roles'),
    projectField,
  ],
  runbook: [
    { key: 'name', label: 'Name', shape: 'text' },
    { key: 'description', label: 'Description', shape: 'text' },
    idList('roleIds', 'Roles'),
    projectField,
  ],
  // a role has only its name: who holds it is set on the agents, rules and runbooks
  role: [{ key: 'name', label: 'Name', shape: 'text' }],
  // a request sets a project's description only; its name names the project in the header
  project: [{ key: 'description', label: 'Description', shape: 'text' }],
  // an org chart change has a body of its own (its edits, what they do, the chart before and after)
  org: [],
  // an SSH access request has a body of its own, AccessRequestBody: its hours and the "Now → If you
  // approve" swap, worked out by hostAccess/logic/accessRequest.ts as on the request card. ChangeFields
  // never reads this table for it, and a row per field here would show the hours twice.
  sshAccess: [],
  // a git action an agent asks to run (pushing, a pull request, an issue, a worktree removal): what
  // approving does, and what it acts on
  git: [
    { key: 'detail', label: 'Approving does', shape: 'text' },
    { key: 'project', label: 'Project', shape: 'text' },
    { key: 'branch', label: 'Branch', shape: 'text', mono: true },
    { key: 'commit', label: 'Commit', shape: 'text', mono: true },
    { key: 'base', label: 'Into', shape: 'text', mono: true },
    { key: 'title', label: 'Title', shape: 'text' },
    { key: 'method', label: 'Merge method', shape: 'text', mono: true },
    { key: 'labels', label: 'Labels', shape: 'list' },
  ],
  // a toolchain an agent asks to have attached: the project it goes on, which toolchain, and which version
  toolchain: [
    { key: 'projectName', label: 'Project', shape: 'text' },
    { key: 'toolchainLabel', label: 'Toolchain', shape: 'text' },
    { key: 'version', label: 'Version', shape: 'text', mono: true },
  ],
};

/** The long text each kind keeps beside its other fields, shown as a diff; a role and a project have none. */
const textKeys: Record<LibraryChangeKind, { key: 'definition' | 'content'; label: string } | null> =
  {
    agent: { key: 'definition', label: 'Definition' },
    rule: { key: 'content', label: 'Content' },
    runbook: { key: 'content', label: 'Content' },
    role: null,
    project: null,
    org: null,
    sshAccess: null,
    // the body of the pull request or issue it opens
    git: { key: 'content', label: 'Body' },
    toolchain: null,
  };

/** A rule's trigger is a kind plus, for a glob trigger, its globs: two rows of the table. */
const flat = (fields: LibraryChangeFields): Record<string, unknown> => {
  if ('trigger' in fields) {
    const { trigger, ...rest } = fields;
    return { ...rest, triggerBy: trigger.by, globs: trigger.by === 'GLOB' ? trigger.globs : [] };
  }
  return { ...fields };
};

const textValue = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const listValue = (value: unknown): ReadonlyArray<string | number> =>
  Array.isArray(value) ? (value as ReadonlyArray<string | number>) : [];

const sameList = (a: ReadonlyArray<unknown>, b: ReadonlyArray<unknown>): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const entries = (
  own: ReadonlyArray<string | number>,
  other: ReadonlyArray<string | number>,
  mark: 'add' | 'del',
  show: (value: string | number) => string,
): Array<ListEntry> =>
  own.map((value) => ({ label: show(value), mark: other.includes(value) ? null : mark }));

const fieldChange = (
  spec: FieldSpec,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
  nameOf: NameOf,
): FieldChange | null => {
  if (spec.shape === 'project') {
    // compared by id, so a project that happens to be named Global still reads as a move
    const id = (fields: Record<string, unknown>): unknown => fields[spec.key] ?? null;
    if (before !== null && id(before) === id(after)) {
      return null;
    }
    return {
      shape: 'text',
      key: spec.key,
      label: spec.label,
      mono: false,
      before: before === null ? null : projectName(before[spec.key], nameOf),
      after: projectName(after[spec.key], nameOf),
    };
  }
  if (spec.shape === 'text') {
    const was = before === null ? null : textValue(before[spec.key]);
    const now = textValue(after[spec.key]);
    return was === now
      ? null
      : {
          shape: 'text',
          key: spec.key,
          label: spec.label,
          mono: spec.mono === true,
          before: was,
          after: now,
        };
  }
  const was = before === null ? [] : listValue(before[spec.key]);
  const now = listValue(after[spec.key]);
  if (sameList(was, now)) {
    return null;
  }
  const { ids } = spec;
  const show = (value: string | number): string =>
    ids === undefined || typeof value === 'string' ? String(value) : nameOf(ids, value);
  return {
    shape: 'list',
    key: spec.key,
    label: spec.label,
    mono: spec.mono === true,
    before: entries(was, now, 'del', show),
    after: entries(now, was, 'add', show),
    widens: spec.widens ?? null,
  };
};

/** The fields `proposed` sets differently from `base`, in table order, without the long text. */
export const changedFields = (
  detail: LibraryChangeDetail,
  nameOf: NameOf = numbered,
): Array<FieldChange> => {
  const before = detail.base === null ? null : flat(detail.base);
  const after = flat(detail.proposed);
  return specs[detail.kind]
    .map((spec) => fieldChange(spec, before, after, nameOf))
    .filter((change) => change !== null);
};

/**
 * The fields a create sets, for the table of what the new item will have: every field with a
 * value, so a new item shows its name and description, and no empty list. A new global item has
 * no Project row; a new project item names its project.
 */
export const newItemFields = (
  detail: LibraryChangeDetail,
  nameOf: NameOf = numbered,
): Array<FieldChange> =>
  changedFields({ ...detail, base: null }, nameOf).filter((change) => {
    if (change.shape === 'list') {
      return change.after.length > 0;
    }
    if (change.key === 'projectId') {
      return typeof (detail.proposed as { projectId?: unknown }).projectId === 'number';
    }
    return change.after !== null && change.after !== '';
  });

/** The long text of a request, before and after, with what to call it; both empty for a role. */
export const textChange = (
  detail: LibraryChangeDetail,
): { label: string; before: string; after: string } => {
  const text = textKeys[detail.kind];
  if (text === null) {
    return { label: '', before: '', after: '' };
  }
  const { key, label } = text;
  const read = (fields: LibraryChangeFields | null): string => {
    const value = fields === null ? null : textValue((fields as Record<string, unknown>)[key]);
    return value ?? '';
  };
  return { label, before: read(detail.base), after: read(detail.proposed) };
};

/** "A", "A and B", "A, B and C". */
export const joinAnd = (items: ReadonlyArray<string>): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * What the change gives the agent that widens its permissions: each tool or project it gains,
 * worded for "This change adds ...". Empty when it widens nothing.
 */
export const widenedBy = (changes: ReadonlyArray<FieldChange>): Array<string> =>
  changes.flatMap((change) =>
    change.shape === 'list' && change.widens !== null
      ? change.after
          .filter((entry) => entry.mark === 'add')
          .map((entry) => `${change.widens}${entry.label}`)
      : [],
  );
