import type { TaskView } from '@shared/validation/Board';
import type {
  RuleFilePublished,
  RuleFileProblem,
  UnimportableFieldsInput,
  RuleConflictView,
  UnimportableRuleCard,
} from '@shared/validation/RuleSync';
import { RULE_DESCRIPTION_MAX, RULE_NAME_MAX } from '@shared/validation/RuleSync';

/*
 * The rules-sync card routes of the Inbox's in-memory hub (server/transport/http/ruleSync.ts,
 * shared/validation/RuleSync.ts): the open cards, the live check, fix and import, dismiss. It judges
 * as the hub does for the two fixable faults: a description over the limit, and a name some rule
 * already has (`takenNames`; `racedNames` become taken only when a fix is sent, as a rule added
 * while the owner typed). Closing a card moves its board task out of the waiting list.
 */

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface RuleSyncFake {
  /** The open cards, by task id. */
  readonly cards: Map<number, UnimportableRuleCard>;
  /** Names some rule of the project already has, shown as clashes. */
  readonly takenNames: Set<string>;
  /** Names that are free when checked and taken when a fix arrives. */
  readonly racedNames: Set<string>;
  /** Where a fix says the file change went. */
  published: RuleFilePublished;
  /** The open rule-sync conflicts, by task id (GET /rule-sync/conflicts). */
  readonly conflicts: Map<number, RuleConflictView>;
  /** When set, GET /rule-sync/conflicts is refused with this message (a 500). */
  conflictsRefusal: string | null;
  readonly answer: (method: string, path: string, body: unknown) => Response | undefined;
}

export const unimportableCard = (
  over: Partial<UnimportableRuleCard> = {},
): UnimportableRuleCard => {
  const description = 'x'.repeat(301);
  return {
    taskId: 812,
    projectId: 3,
    projectName: 'Storefront',
    path: '.claude/rules/branching.md',
    open: true,
    hasFrontmatter: true,
    problems: [
      {
        kind: 'descriptionTooLong',
        field: 'description',
        message: 'The description is 301 characters; the limit is 255.',
        value: description,
        length: 301,
        limit: RULE_DESCRIPTION_MAX,
      },
    ],
    fields: { name: 'branching', description, trigger: { by: 'ALWAYS' } },
    fixable: true,
    limits: { nameMax: RULE_NAME_MAX, descriptionMax: RULE_DESCRIPTION_MAX },
    fileUrl: 'https://github.com/acme/storefront/blob/main/.claude/rules/branching.md',
    ...over,
  };
};

export const fakeRuleSync = (
  tasks: Map<number, TaskView>,
  initial: ReadonlyArray<UnimportableRuleCard> = [],
): RuleSyncFake => {
  const cards = new Map(initial.map((card) => [card.taskId, card]));
  const takenNames = new Set<string>();
  const racedNames = new Set<string>();
  const fake: RuleSyncFake = {
    cards,
    takenNames,
    racedNames,
    published: {
      kind: 'pullRequest',
      number: 142,
      url: 'https://github.com/acme/storefront/pull/142',
      branch: 'hub/rules-sync-1',
    },
    conflicts: new Map(),
    conflictsRefusal: null,
    answer: (method, path, body) => answer(method, path, body),
  };

  const problemsOf = (
    card: UnimportableRuleCard,
    edits: UnimportableFieldsInput,
  ): Array<RuleFileProblem> => {
    const name = (edits.name ?? card.fields?.name ?? '').trim();
    const description = (edits.description ?? card.fields?.description ?? '').trim();
    const found: Array<RuleFileProblem> = [];
    if (takenNames.has(name)) {
      found.push({
        kind: 'nameTaken',
        field: 'name',
        message: `The name ${name} already exists in ${card.projectName}.`,
        value: name,
        clash: { ruleId: 91, projectId: card.projectId, projectName: card.projectName },
      });
    }
    if (description.length > RULE_DESCRIPTION_MAX) {
      found.push({
        kind: 'descriptionTooLong',
        field: 'description',
        message: `The description is ${description.length} characters; the limit is ${RULE_DESCRIPTION_MAX}.`,
        value: description,
        length: description.length,
        limit: RULE_DESCRIPTION_MAX,
      });
    }
    return found;
  };

  const close = (taskId: number, status: 'done' | 'cancelled'): TaskView => {
    const held = tasks.get(taskId);
    if (held === undefined) {
      throw new Error(`The fake hub has no card ${taskId}`);
    }
    const closed: TaskView = {
      ...held,
      status,
      blockedBy: null,
      blockedByActor: null,
      blockedReason: null,
      statusChangedAt: new Date().toISOString(),
      version: held.version + 1,
    };
    tasks.set(taskId, closed);
    cards.delete(taskId);
    return closed;
  };

  const fix = (card: UnimportableRuleCard, body: UnimportableFieldsInput): Response => {
    if (body.name !== undefined && racedNames.has(body.name.trim())) {
      return json(
        {
          error: `Not imported: a rule named ${body.name.trim()} was added since you opened this. Pick another name.`,
          code: 'nameTaken',
          issues: [{ path: 'name', message: `A rule named ${body.name.trim()} already exists.` }],
        },
        409,
      );
    }
    const problems = problemsOf(card, body);
    if (problems.length > 0) {
      return json(
        {
          error: `Not imported: ${problems.map((problem) => problem.message).join(' ')}`,
          code: 'invalidField',
          issues: problems.map((problem) => ({ path: problem.field, message: problem.message })),
        },
        400,
      );
    }
    const task = close(card.taskId, 'done');
    return json({
      task,
      ruleId: 92,
      ruleName: (body.name ?? card.fields?.name ?? '').trim(),
      path: card.path,
      published: fake.published,
    });
  };

  const answer = (method: string, path: string, body: unknown): Response | undefined => {
    if (method === 'GET' && path === '/rule-sync/conflicts') {
      return fake.conflictsRefusal === null
        ? json({ conflicts: [...fake.conflicts.values()] })
        : json({ error: fake.conflictsRefusal }, 500);
    }
    if (method === 'GET' && path === '/rule-sync/unimportable') {
      return json({ cards: [...cards.values()] });
    }
    const one = /^\/rule-sync\/unimportable\/(\d+)\/(check|fix|dismiss)$/.exec(path);
    if (method !== 'POST' || one?.[1] === undefined) {
      return undefined;
    }
    const card = cards.get(Number(one[1]));
    if (card === undefined) {
      return json({ error: 'That is not an open rule card', code: 'notUnimportableCard' }, 404);
    }
    if (one[2] === 'check') {
      return json({ problems: problemsOf(card, body as UnimportableFieldsInput) });
    }
    if (one[2] === 'fix') {
      return fix(card, body as UnimportableFieldsInput);
    }
    return json({ task: close(card.taskId, 'cancelled') });
  };
  return fake;
};
