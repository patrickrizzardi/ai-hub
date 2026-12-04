import type { TaskEventView, TaskView } from '@shared/validation/Board';
import type { TaskVerificationView } from '@shared/validation/Verification';
import { VERIFY_FAIL_LIMIT } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Markdown } from '@/components/ui/Markdown';
import { isWaiting, statusLabels } from '@/lib/cards';
import { cx } from '@/lib/cx';

import { useHistory } from '../../board/api/queries';
import { AgentMark, StatusPill } from '../../board/components/Atoms';
import { shortDate } from '../logic/labels';
import type { CardNode, PlanTree, StepNode } from '../logic/tree';
import { isVerifying } from '../logic/tree';
import {
  Fact,
  Facts,
  Glyph,
  Go as GoLink,
  Mark,
  Muted,
  NowTag,
  Section,
  Spin,
  StepCheck,
  Txt,
} from './Atoms';
import type { Go } from './PaneParts';
import { BoardLink, PaneHead, WhereItSits } from './PaneParts';

/* The pane for a picked card, and for a picked step with its place in the chain. */

const planTitleOf = (tree: PlanTree, card: CardNode): string | null => {
  const plan = card.parent === null ? undefined : tree.nodes.get(card.parent);
  return plan?.kind === 'plan' ? `plan #${plan.plan.id} ${plan.plan.title}` : null;
};

const stepsOf = (tree: PlanTree, card: CardNode): Array<StepNode> =>
  card.children.flatMap((child) => {
    const step = tree.nodes.get(child);
    return step?.kind === 'step' ? [step] : [];
  });

/** A card's steps, each picking itself, the one being viewed marked. */
const Steps = ({
  steps,
  current,
  onGo,
}: {
  readonly steps: ReadonlyArray<StepNode>;
  readonly current: string | null;
  readonly onGo: Go;
}): ReactElement => (
  <ul className="m-0 grid list-none gap-0.5 p-0">
    {steps.map((step) => (
      <li key={step.key}>
        <button
          type="button"
          onClick={() => onGo(step.key)}
          aria-current={step.key === current ? 'true' : undefined}
          className={cx(
            'flex w-full cursor-pointer items-center gap-2.5 rounded-control border-0 px-2 py-[7px] text-left text-ui text-fg max-[720px]:min-h-11',
            step.key === current
              ? 'bg-acc-soft shadow-[inset_2px_0_0_var(--color-acc)]'
              : 'bg-transparent hover:bg-surface-2',
          )}
        >
          <StepCheck state={step.state} />
          <span className={cx('min-w-0 flex-1', step.state === 'done' && 'text-dim')}>
            {step.step.text}
          </span>
          {step.state === 'now' ? <NowTag>ticking now</NowTag> : null}
        </button>
      </li>
    ))}
  </ul>
);

const verdictWords = (check: TaskVerificationView): string => {
  if (check.verdict === null) {
    return 'Checking';
  }
  if (check.verdict === 'none') {
    return 'Ended without a verdict';
  }
  return check.verdict === 'pass' ? 'Passed' : 'Failed';
};

/** The verifier sessions of the card's latest round, each with its lens and result. */
const Verification = ({ card }: { readonly card: TaskView }): ReactElement => (
  <div className="grid gap-0.5">
    {card.verifications.map((check) => (
      <div key={check.id} className="grid gap-1.5 rounded-control bg-bg px-2 py-[7px]">
        <div
          className={cx(
            'grid grid-cols-[18px_auto_minmax(0,1fr)_auto] items-center gap-2.5 text-label max-[720px]:grid-cols-[18px_minmax(0,1fr)_auto]',
            check.verdict === null && 'text-st-needs-review',
            check.verdict === 'pass' && 'text-ok',
            (check.verdict === 'fail' || check.verdict === 'none') && 'text-crit',
          )}
        >
          {check.verdict === null ? <Spin /> : null}
          {check.verdict === 'pass' ? <Glyph name="check" size={14} /> : null}
          {check.verdict === 'fail' || check.verdict === 'none' ? (
            <Glyph name="x" size={14} />
          ) : null}
          <span className="font-mono text-fg">{check.agentName ?? `agent ${check.agentId}`}</span>
          <span className="overflow-hidden text-ellipsis whitespace-nowrap text-dim max-[720px]:col-[2/-1] max-[720px]:row-2 max-[720px]:whitespace-normal">
            Lens: {check.lens}
          </span>
          <span className="font-mono text-meta leading-none font-medium whitespace-nowrap">
            {verdictWords(check)}
            {check.round > 1 ? `, round ${check.round}` : ''}
          </span>
        </div>
        {check.findings.length === 0 ? null : (
          <ul className="m-0 grid list-none gap-1 py-0 pr-0 pl-7 text-label leading-[1.45] text-dim">
            {check.findings.map((finding) => (
              <li key={finding}>{finding}</li>
            ))}
          </ul>
        )}
      </div>
    ))}
  </div>
);

/** The amber or red box of a card that waits on a call: the owner's, or its leader's. */
const BlockedBox = ({ card }: { readonly card: TaskView }): ReactElement | null => {
  if (card.status !== 'blocked') {
    return null;
  }
  const mine = isWaiting(card);
  return (
    <Section>
      <div
        className={cx(
          'grid gap-2.5 rounded-control px-3.5 py-3',
          mine
            ? 'bg-warn-soft shadow-[inset_0_0_0_1px_var(--color-warn-hair)]'
            : 'bg-crit-soft shadow-[inset_0_0_0_1px_var(--color-crit-edge)]',
        )}
      >
        <span
          className={cx(
            'flex items-center gap-2 text-ui font-semibold',
            mine ? 'text-warn' : 'text-crit',
          )}
        >
          <Glyph name={mine ? 'me' : 'stop'} size={15} />
          {mine ? 'Needs you: only you can unblock it' : 'Blocked on its leader'}
        </span>
        {card.blockedReason === null ? null : (
          <Markdown source={card.blockedReason} size="bubble" />
        )}
        {card.failedVerifications > 0 && !mine ? (
          <p className="m-0 text-label text-dim">
            Verification failed {card.failedVerifications} of {VERIFY_FAIL_LIMIT} times.
          </p>
        ) : null}
        {mine ? (
          <div className="flex flex-wrap gap-2">
            <Link
              to="/inbox"
              className="inline-flex items-center gap-[7px] rounded-control bg-warn px-2.5 py-[7px] text-label leading-none font-medium text-on-warn no-underline hover:opacity-90"
            >
              Answer it in the Inbox
            </Link>
          </div>
        ) : null}
      </div>
    </Section>
  );
};

const HistoryLines = ({
  events,
}: {
  readonly events: ReadonlyArray<TaskEventView>;
}): ReactElement => (
  <ol className="m-0 grid list-none gap-1.5 p-0">
    {events.map((event) => (
      <li
        key={event.id}
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-2.5 text-label text-dim"
      >
        <b className="font-mono text-micro leading-[1.6] font-medium whitespace-nowrap text-faint">
          {shortDate(event.at)}
        </b>
        <span className="min-w-0">
          <span className="text-fg">
            {event.fromStatus === null ? 'Created' : statusLabels[event.fromStatus]} to{' '}
            {statusLabels[event.toStatus]}
          </span>
          {event.actorName === null ? '' : ` by ${event.actorName}`}
          {event.note === null ? null : (
            <span className="block overflow-hidden text-ellipsis whitespace-pre-line">
              {event.note.split('\n')[0]}
            </span>
          )}
        </span>
      </li>
    ))}
  </ol>
);

const StatusMarks = ({ card }: { readonly card: TaskView }): ReactElement => (
  <>
    <StatusPill status={card.status} />
    {isWaiting(card) ? (
      <Mark tone="needs">
        <Glyph name="me" size={11} />
        Needs you
      </Mark>
    ) : null}
    {card.failedVerifications > 0 && card.status !== 'done' ? (
      <Mark tone="fail">
        <Glyph name="x" size={11} />
        Failed {card.failedVerifications} of {VERIFY_FAIL_LIMIT}
      </Mark>
    ) : null}
    {isVerifying(card) ? (
      <Mark tone="ver">
        <Spin />
        Verifying
      </Mark>
    ) : null}
    <AgentMark name={card.assignedAgent?.name ?? null} />
  </>
);

export const CardPane = ({
  tree,
  node,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: CardNode;
  readonly onGo: Go;
}): ReactElement => {
  const { card } = node;
  const steps = stepsOf(tree, node);
  const history = useHistory(card.id);
  const plan = planTitleOf(tree, node);
  return (
    <section aria-label={card.title}>
      <PaneHead
        eyebrow={plan === null ? `Card #${card.id}` : `Card #${card.id} · ${plan}`}
        title={card.title}
        meta={<StatusMarks card={card} />}
        actions={<BoardLink cardId={card.id}>Open on the board</BoardLink>}
      />
      <WhereItSits tree={tree} node={node} onGo={onGo} />
      <BlockedBox card={card} />
      <Section title="Facts">
        <Facts>
          <Fact label="Assigned">
            <AgentMark name={card.assignedAgent?.name ?? null} />
          </Fact>
          <Fact label="Status">
            <StatusPill status={card.status} />
          </Fact>
          {steps.length === 0 ? null : (
            <Fact label="Steps">
              {steps.filter((step) => step.state === 'done').length} of {steps.length} ticked
            </Fact>
          )}
        </Facts>
      </Section>
      <Section title="Done when">
        {card.exitTest === null ? (
          <Muted>No exit test on this card.</Muted>
        ) : (
          <Txt>{card.exitTest}</Txt>
        )}
      </Section>
      <Section title="Worker's claims">
        {card.claims === null || card.claims.length === 0 ? (
          <Muted>No claims yet. The worker writes them when it moves the card to review.</Muted>
        ) : (
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {card.claims.map((claim) => (
              <li
                key={claim.criterion}
                className="flex gap-2 text-ui leading-[1.45] before:mt-2 before:size-1 before:flex-none before:rounded-round before:bg-dim before:content-['']"
              >
                <span className="grid gap-0.5">
                  <span>{claim.criterion}</span>
                  <span className="text-label text-dim">{claim.evidence}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {card.verifications.length === 0 ? null : (
        <Section title="Verification">
          <Verification card={card} />
        </Section>
      )}
      {steps.length === 0 ? null : (
        <Section title="Steps">
          <Steps steps={steps} current={null} onGo={onGo} />
        </Section>
      )}
      <Section title="History">
        {history.data === undefined ? (
          <Muted>
            {history.isError ? 'The history could not be read.' : 'Reading the history…'}
          </Muted>
        ) : (
          <HistoryLines events={history.data} />
        )}
      </Section>
    </section>
  );
};

export const StepPane = ({
  tree,
  node,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: StepNode;
  readonly onGo: Go;
}): ReactElement | null => {
  const cardNode = node.parent === null ? undefined : tree.nodes.get(node.parent);
  if (cardNode?.kind !== 'card') {
    return null;
  }
  const { card } = cardNode;
  const words = { done: 'Ticked', now: 'ticking now', todo: 'Still to do' } as const;
  return (
    <section aria-label={node.step.text}>
      <PaneHead
        eyebrow={`Step ${node.index} of ${node.of} · Card #${card.id}`}
        title={node.step.text}
        meta={
          <>
            {node.state === 'now' ? <NowTag>{words.now}</NowTag> : <Mark>{words[node.state]}</Mark>}
            <AgentMark name={card.assignedAgent?.name ?? null} />
          </>
        }
        actions={<BoardLink cardId={card.id}>Open the card on the board</BoardLink>}
      />
      <WhereItSits tree={tree} node={node} onGo={onGo} />
      <Section title="Facts">
        <Facts>
          <Fact label="Card">
            <GoLink onGo={() => onGo(cardNode.key)}>
              #{card.id} {card.title}
            </GoLink>
          </Fact>
          <Fact label="Worker">
            <AgentMark name={card.assignedAgent?.name ?? null} />
          </Fact>
          <Fact label="Card status">
            <StatusPill status={card.status} />
          </Fact>
        </Facts>
      </Section>
      <Section title="The card's steps">
        <Steps steps={stepsOf(tree, cardNode)} current={node.key} onGo={onGo} />
      </Section>
      <Section title="The card is done when">
        {card.exitTest === null ? (
          <Muted>No exit test on this card.</Muted>
        ) : (
          <Txt>{card.exitTest}</Txt>
        )}
      </Section>
    </section>
  );
};
