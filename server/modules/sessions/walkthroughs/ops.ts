import { sequelize } from '../../../database/models';
import { HubToolError } from '../../claude';
import type {
  HubCaller,
  HubOps,
  StepperChangesInput,
  StepperInput,
  StepperOutcome,
  StepperStepInput,
} from '../../claude';
import Agent from '../../../database/models/Agent';
import { stillGranted } from '../hubGrant';
import { talksToOwnerDirectly } from '../ownerQuestions';
import { addStep, editStep, endWalkthrough, removeStep, showStep, startWalkthrough } from './rules';
import type { Changed, Outcome, StepChanges, StepInput, Walkthrough } from './rules';
import {
  WALKTHROUGH_COLUMNS,
  liveWalkthroughOf,
  publishWalkthrough,
  rulesStateOf,
  saveRulesState,
  walkthroughRows,
} from './store';
import { stateText } from './wording';

const TOOL = 'mcp__hub__stepper';

const stepInputOf = (step: StepperStepInput): StepInput => ({
  title: step.title,
  body: step.body,
  nextOpen: step.nextOpen,
  question:
    step.question === null || step.question === undefined
      ? null
      : {
          text: step.question.text,
          options: step.question.options.map((option) => ({
            label: option.label,
            goTo: option.goTo ?? null,
          })),
        },
});

const changesOf = (changes: StepperChangesInput): StepChanges => ({
  title: changes.title,
  body: changes.body,
  nextOpen: changes.nextOpen,
  question:
    changes.question === undefined
      ? undefined
      : stepInputOf({ title: '', body: '', question: changes.question }).question,
});

const needed = <Value>(value: Value | undefined, name: string, action: string): Value => {
  if (value === undefined) throw new HubToolError(`${action} needs ${name}`);
  return value;
};

const settled = <Extra extends object>(outcome: Outcome<Extra>): Changed<Extra> => {
  if (!outcome.ok) throw new HubToolError(outcome.reason);
  return outcome;
};

const plain = (outcome: Outcome): LiveChange => ({ walkthrough: settled(outcome).walkthrough });

interface Additions {
  steps: Array<StepperStepInput>;
  afterKey: string | null;
  reason: string;
  now: string;
}

const addAll = (
  walkthrough: Walkthrough,
  { steps, afterKey, reason, now }: Additions,
): LiveChange => {
  const keys: Array<string> = [];
  let current = walkthrough;
  let after = afterKey;
  for (const step of steps) {
    const added = settled(
      addStep(current, { input: stepInputOf(step), afterKey: after, reason }, now),
    );
    current = added.walkthrough;
    keys.push(added.key);
    after = added.key;
  }
  const [firstKey] = keys;
  const showing = current.steps.find((step) => step.key === firstKey)?.state === 'current';
  return {
    walkthrough: current,
    note: `Added step ${keys.join(', ')}${showing ? `; step ${firstKey ?? ''} is now showing to the owner` : ''}.`,
  };
};

const mayLead = async (caller: HubCaller): Promise<void> => {
  if (!(await talksToOwnerDirectly(caller))) {
    throw new HubToolError(
      'only an agent the owner talks to directly can lead the owner through a walkthrough, and another agent started or holds your session.',
    );
  }
};

const startNew = async (
  caller: HubCaller & { agentId: number },
  input: StepperInput,
): Promise<StepperOutcome> => {
  const title = needed(input.title, 'title', 'start');
  const steps = needed(input.steps, 'steps', 'start');
  const started = startWalkthrough(title, steps.map(stepInputOf), new Date().toISOString());
  if (!started.ok) throw new HubToolError(started.reason);
  const agent = await Agent.findOne({
    attributes: ['name'],
    where: { id: caller.agentId, userId: caller.userId },
  });
  if (agent === null) throw new HubToolError('Your agent no longer exists');
  const { walkthrough } = started;
  const id = await sequelize.transaction(async (transaction) => {
    const replaced = await walkthroughRows(
      `UPDATE "sessionWalkthroughs"
          SET "state" = 'ended', "endReason" = $3, "waiting" = FALSE, "endedAt" = now()
        WHERE "userId" = $1 AND "liveSessionId" = $2 AND "state" = 'live'
       RETURNING ${WALKTHROUGH_COLUMNS}`,
      [caller.userId, caller.sessionId, `replaced by “${title}”`],
      { transaction },
    );
    const [row] = await walkthroughRows(
      `INSERT INTO "sessionWalkthroughs"
         ("id", "sessionId", "userId", "sessionIds", "liveSessionId", "agentName", "title", "steps")
       VALUES (gen_random_uuid(), $1, $2, ARRAY[$1]::uuid[], $1, $3, $4, $5::jsonb)
       RETURNING ${WALKTHROUGH_COLUMNS}`,
      [caller.sessionId, caller.userId, agent.name, title, JSON.stringify(walkthrough.steps)],
      { transaction },
    );
    if (row === undefined) throw new Error('The walkthrough insert returned no row');
    return { created: row.id, replaced: replaced.map(({ id: replacedId }) => replacedId) };
  });
  await Promise.all(
    [...id.replaced, id.created].map(async (each) => publishWalkthrough(caller.userId, each)),
  );
  return {
    walkthroughId: id.created,
    text: `Started. Step 1 is showing to the owner.\n${stateText(walkthrough)}`,
  };
};

interface LiveChange {
  walkthrough: Walkthrough;
  note?: string;
}

const changeLive = async (
  caller: HubCaller,
  apply: (walkthrough: Walkthrough, now: string) => LiveChange,
): Promise<StepperOutcome> => {
  const result = await sequelize.transaction(async (transaction) => {
    const row = await liveWalkthroughOf(caller.userId, caller.sessionId, {
      transaction,
      forUpdate: true,
    });
    if (row === null || row.state !== 'live') {
      throw new HubToolError('You have no live walkthrough: call stepper with action start');
    }
    const changed = apply(rulesStateOf(row), new Date().toISOString());
    await saveRulesState(row.id, changed.walkthrough, transaction);
    return { id: row.id, changed };
  });
  await publishWalkthrough(caller.userId, result.id);
  const note = result.changed.note === undefined ? '' : `${result.changed.note}\n`;
  return { walkthroughId: result.id, text: `${note}${stateText(result.changed.walkthrough)}` };
};

const readLive = async (caller: HubCaller): Promise<StepperOutcome> => {
  const row = await liveWalkthroughOf(caller.userId, caller.sessionId);
  if (row === null) {
    throw new HubToolError('You have no walkthrough: call stepper with action start');
  }
  return { walkthroughId: row.id, text: stateText(rulesStateOf(row)) };
};

const apply = async (
  caller: HubCaller & { agentId: number },
  input: StepperInput,
): Promise<StepperOutcome> => {
  const { reason } = input;
  switch (input.action) {
    case 'start':
      return startNew(caller, input);
    case 'read':
      return readLive(caller);
    case 'add':
      return changeLive(caller, (walkthrough, now) =>
        addAll(walkthrough, {
          steps: needed(input.steps, 'steps', 'add'),
          afterKey: input.after ?? null,
          reason: needed(reason, 'reason', 'add'),
          now,
        }),
      );
    case 'edit':
      return changeLive(caller, (walkthrough, now) =>
        plain(
          editStep(
            walkthrough,
            {
              key: needed(input.key, 'key', 'edit'),
              changes: changesOf(needed(input.changes, 'changes', 'edit')),
              reason: needed(reason, 'reason', 'edit'),
            },
            now,
          ),
        ),
      );
    case 'remove':
      return changeLive(caller, (walkthrough, now) =>
        plain(
          removeStep(
            walkthrough,
            { key: needed(input.key, 'key', 'remove'), reason: needed(reason, 'reason', 'remove') },
            now,
          ),
        ),
      );
    case 'show':
      return changeLive(caller, (walkthrough, now) =>
        plain(showStep(walkthrough, needed(input.key, 'key', 'show'), now)),
      );
    case 'end':
      return changeLive(caller, (walkthrough, now) =>
        plain(endWalkthrough(walkthrough, reason ?? null, now)),
      );
    default: {
      const unhandled: never = input.action;
      throw new HubToolError(`Unknown action ${String(unhandled)}`);
    }
  }
};

export const stepperOps = (caller: HubCaller & { agentId: number }): Pick<HubOps, 'stepper'> => ({
  stepper: async (input) => {
    await stillGranted(caller, TOOL);
    await mayLead(caller);
    return apply(caller, input);
  },
});
