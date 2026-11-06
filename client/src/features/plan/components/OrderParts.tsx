import type { BoardPlanPageView, BoardPlanView, TaskView } from '@shared/validation/Board';
import { VERIFY_FAIL_LIMIT } from '@shared/validation/Board';
import type { PlanPlanningView } from '@shared/validation/PlanPlanning';
import type { ReactElement, ReactNode } from 'react';

import { Markdown } from '@/components/ui/Markdown';
import { isWaiting } from '@/lib/cards';
import { cx } from '@/lib/cx';

import { AgentMark, StatusPill } from '../../board/components/Atoms';
import { useAgents } from '../../library/api/queries';
import { useOrgVerifiers } from '../api/queries';
import { levelWord, rigorWord, shortDate, styleWord } from '../logic/labels';
import type { PlanNode, PlanTree, Progress, TreeNode } from '../logic/tree';
import { cardsUnder, isVerifying, planLabel, progressOf } from '../logic/tree';
import { Glyph, Go as GoLink, LiveDot, Mark, Muted, Prog, Spin, Tag } from './Atoms';
import type { Go } from './PaneParts';

/* The parts of a plan's order (PlanPane.tsx): each shows what the plan's records hold and nothing
   they do not. */

export const Sub = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <h4 className="m-0 mt-0.5 text-meta leading-[1.3] font-medium text-faint">{title}</h4>
    {children}
  </div>
);

/** A paragraph the planner wrote, as markdown, or a quiet line when it has not been written. */
export const Paragraph = ({
  text,
  missing,
}: {
  readonly text: string | undefined;
  readonly missing: string;
}): ReactElement =>
  text === undefined || text.trim() === '' ? (
    <Muted>{missing}</Muted>
  ) : (
    <div className="max-w-[75ch] text-fg">
      <Markdown source={text} size="bubble" />
    </div>
  );

const Mark2 = ({
  children,
  dim = false,
}: {
  readonly children: ReactNode;
  readonly dim?: boolean;
}): ReactElement => (
  <span
    className={cx(
      'font-mono text-[10.5px] leading-[1.3] font-medium tracking-[0.06em] uppercase',
      dim ? 'text-faint' : 'text-warn',
    )}
  >
    {children}
  </span>
);

const Quote = ({
  children,
  dim = false,
}: {
  readonly children: string;
  readonly dim?: boolean;
}): ReactElement => (
  <q
    className={cx(
      'leading-[1.5] whitespace-pre-line',
      dim ? 'text-ui text-dim' : 'text-row text-fg',
    )}
  >
    {children}
  </q>
);

const intentMark = (page: BoardPlanPageView): string => {
  if (page.intentSource === 'approved') {
    return 'Approved by the owner';
  }
  return page.intentSource === 'quoted' ? "The owner's words" : 'Intent';
};

export const Intent = ({
  page,
  carried,
  onGo,
}: {
  readonly page: BoardPlanPageView;
  readonly carried: ReadonlyArray<{ node: PlanNode; page: BoardPlanPageView | undefined }>;
  readonly onGo: Go;
}): ReactElement => {
  const words = page.paragraphs?.intent?.trim() ?? '';
  const reading = page.intentReading;
  return (
    <>
      {words === '' ? (
        <Muted>No intent written yet.</Muted>
      ) : (
        <div className="grid gap-1 border-l-2 border-acc py-px pl-3">
          <Mark2>{intentMark(page)}</Mark2>
          <Quote>{words}</Quote>
          {page.intentSource === 'quoted' ? (
            <small className="text-meta text-faint">Quoted from your message</small>
          ) : null}
        </div>
      )}
      {reading === null ? null : (
        <div className="ml-3.5 grid gap-[7px] rounded-control bg-bg px-[13px] py-[11px] shadow-[inset_0_0_0_1px_var(--color-line)]">
          <span className="font-mono text-[10.5px] leading-[1.3] font-medium tracking-[0.06em] text-acc-2 uppercase">
            My reading of your intent
          </span>
          <span className="-mt-[3px] text-meta text-faint">
            The planning agent&apos;s interpretation, not your words
          </span>
          <p className="m-0 max-w-[75ch] text-ui leading-[1.55] whitespace-pre-line text-fg">
            {reading.reading}
          </p>
          {reading.unsure.length === 0 ? null : (
            <>
              <h4 className="m-0 mt-1 text-meta leading-[1.3] font-medium text-dim">
                What I&apos;m not sure about
              </h4>
              <ul className="m-0 grid list-none gap-[5px] p-0">
                {reading.unsure.map((item) => (
                  <li
                    key={item}
                    className="flex gap-2 text-label leading-[1.45] text-dim before:mt-px before:grid before:size-[15px] before:flex-none before:place-items-center before:rounded-round before:font-mono before:text-[10px] before:font-semibold before:text-acc-2 before:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-acc-2)_45%,transparent)] before:content-['?']"
                  >
                    {item}
                  </li>
                ))}
              </ul>
            </>
          )}
          <small className="text-meta text-faint">
            Written by the planning agent · {shortDate(reading.writtenAt)}
          </small>
        </div>
      )}
      {carried.map(({ node, page: above }) => {
        const text = above?.paragraphs?.intent?.trim() ?? '';
        return text === '' ? null : (
          <div key={node.key} className="mt-1 grid gap-1 border-l-2 border-line-tree py-px pl-3">
            <Mark2 dim>
              Carried down from <GoLink onGo={() => onGo(node.key)}>{planLabel(node.plan)}</GoLink>
              {above?.intentSource === 'approved' ? ' · approved by the owner' : ''}
              {above?.intentSource === 'quoted' ? " · the owner's words" : ''}
            </Mark2>
            <Quote dim>{text}</Quote>
          </div>
        );
      })}
    </>
  );
};

const dependencyWords = (card: TaskView, tree: PlanTree): string | null => {
  if (card.dependsOn.length === 0) {
    return null;
  }
  const names = card.dependsOn.map((id) => `#${id}`);
  const list =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  const open = card.dependsOn.some((id) => {
    const above = tree.nodes.get(`card-${id}`);
    return above?.kind !== 'card' || above.card.status !== 'done';
  });
  return open ? `Waits on ${list}` : `After ${list}`;
};

/** One row of Execution: a child plan, or a card with what it is done when and what it waits on. */
export const ExecutionRow = ({
  tree,
  node,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: TreeNode;
  readonly onGo: Go;
}): ReactElement | null => {
  if (node.kind === 'step') {
    return null;
  }
  const row =
    'grid w-full cursor-pointer grid-cols-[52px_minmax(0,1fr)_auto] items-start gap-x-3.5 gap-y-1 rounded-control border-0 bg-transparent px-2 py-2.5 text-left text-fg hover:bg-surface-2 max-[720px]:grid-cols-[44px_minmax(0,1fr)] max-[720px]:px-1';
  const side =
    'flex flex-col items-end gap-[7px] max-[720px]:col-2 max-[720px]:flex-row max-[720px]:flex-wrap max-[720px]:items-center';
  const lbl =
    'pt-[3px] font-mono text-[10.5px] leading-none font-medium whitespace-nowrap text-faint';
  if (node.kind === 'plan') {
    const progress = progressOf(cardsUnder(tree, node.key));
    const kind = [levelWord(node.plan), styleWord(node.plan)]
      .filter((part) => part !== null)
      .join(' · ');
    return (
      <li>
        <button type="button" className={row} onClick={() => onGo(node.key)}>
          <span className={lbl}>{planLabel(node.plan)}</span>
          <span className="grid min-w-0 gap-[5px]">
            <span className="text-row leading-[1.35] font-medium">{node.plan.title}</span>
            {kind === '' ? null : (
              <span className="text-label leading-[1.5] text-dim">{kind} plan</span>
            )}
          </span>
          <span className={side}>
            <StatusPill status={node.plan.status} />
            <Prog progress={progress} className="text-micro">
              {progress.done}/{progress.total}
            </Prog>
          </span>
        </button>
      </li>
    );
  }
  const { card } = node;
  const waits = dependencyWords(card, tree);
  return (
    <li>
      <button type="button" className={row} onClick={() => onGo(node.key)}>
        <span className={lbl}>#{card.id}</span>
        <span className="grid min-w-0 gap-[5px]">
          <span className="text-row leading-[1.35] font-medium">{card.title}</span>
          {card.exitTest === null ? null : (
            <span className="max-w-[72ch] text-label leading-[1.5] text-dim">
              <b className="mr-1 font-medium text-faint">Done when</b>
              {card.exitTest}
            </span>
          )}
          <span className="flex flex-wrap gap-[5px] empty:hidden">
            {waits === null ? null : (
              <Mark>
                <Glyph name="link" size={11} />
                {waits}
              </Mark>
            )}
            {isWaiting(card) ? (
              <Mark tone="needs">
                <Glyph name="me" size={11} />
                Needs you
              </Mark>
            ) : null}
            {isVerifying(card) ? (
              <Mark tone="ver">
                <Spin />
                Verifying
              </Mark>
            ) : null}
            {card.failedVerifications > 0 && card.status !== 'done' ? (
              <Mark tone="fail">
                <Glyph name="x" size={11} />
                Failed {card.failedVerifications} of {VERIFY_FAIL_LIMIT}
              </Mark>
            ) : null}
          </span>
        </span>
        <span className={side}>
          <StatusPill status={card.status} />
          <AgentMark name={card.assignedAgent?.name ?? null} />
        </span>
      </button>
    </li>
  );
};

export const Risks = ({
  planning,
}: {
  readonly planning: PlanPlanningView | undefined;
}): ReactElement => {
  const hard = planning?.hardToUndo ?? null;
  if (planning === undefined) {
    return <Muted>Reading what planning recorded…</Muted>;
  }
  if (hard === null) {
    return <Muted>No planning session recorded what is hard to undo for this plan.</Muted>;
  }
  if ('none' in hard) {
    return <Muted>Planning named nothing hard to undo.</Muted>;
  }
  const kinds: Readonly<Record<string, string>> = {
    data: 'Data',
    money: 'Money',
    publishedApi: 'Published API',
  };
  return (
    <>
      <Muted>
        {hard.approved
          ? 'You approved these when the plan was approved. Nothing asks again while it runs.'
          : 'These wait on your approval before the plan goes on.'}
      </Muted>
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {hard.items.map((item) => (
          <li key={item.what} className="grid gap-1.5 rounded-control bg-bg px-3 py-2.5">
            <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
              <b className="min-w-0 flex-[1_1_260px] text-ui leading-[1.4] font-medium">
                {item.what}
              </b>
              <span
                className={cx(
                  'inline-flex flex-none items-center gap-[5px] rounded-chip px-1.5 py-1 text-micro leading-none font-medium whitespace-nowrap',
                  hard.approved ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
                )}
              >
                {hard.approved ? <Glyph name="check" size={11} strokeWidth={2.4} /> : null}
                {hard.approved ? 'Approved at planning' : 'Waiting on your approval'}
              </span>
            </span>
            <span className="text-label leading-[1.5] text-dim">
              <em className="mr-1 text-faint not-italic">Hard to undo</em>
              {kinds[item.kind] ?? item.kind}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
};

/** Which allowed verifier agents check each of the plan's own cards, by the lenses it asks for. */
export const Verifiers = ({
  tree,
  node,
  page,
  onGo,
}: {
  readonly tree: PlanTree;
  readonly node: PlanNode;
  readonly page: BoardPlanPageView;
  readonly onGo: Go;
}): ReactElement | null => {
  const agents = useAgents();
  const org = useOrgVerifiers();
  const cards = node.children.flatMap((child) => {
    const card = tree.nodes.get(child);
    return card?.kind === 'card' ? [card.card] : [];
  });
  if (cards.length === 0) {
    return null;
  }
  const allowed = new Set(page.verifierAgentIds ?? org.data?.verifierAgentIds ?? []);
  const verifiers = (agents.data ?? []).filter((agent) => allowed.has(agent.id));
  return (
    <Sub
      title={
        page.verifierAgentIds === null
          ? "Verifiers on each card, from the org's list"
          : "Verifiers on each card, from the plan's own list"
      }
    >
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {cards.map((card) => (
          <li key={card.id}>
            <button
              type="button"
              onClick={() => onGo(`card-${card.id}`)}
              className="grid w-full cursor-pointer grid-cols-[76px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-control border-0 bg-bg px-2.5 py-2 text-left text-label hover:bg-surface-2 max-[720px]:min-h-11 max-[720px]:grid-cols-[minmax(0,1fr)]"
            >
              <span className="font-mono text-[10.5px] leading-none font-medium text-faint">
                #{card.id}
              </span>
              <span className="flex min-w-0 flex-wrap gap-[5px]">
                {card.verifyLenses.length === 0 ? (
                  <span className="text-small text-faint">
                    No verifier lens: its leader verifies it
                  </span>
                ) : (
                  card.verifyLenses.map((lens) => {
                    const names = verifiers
                      .filter((agent) => agent.verifierLens === lens)
                      .map((agent) => agent.name);
                    return (
                      <Tag key={lens}>
                        <span className="text-fg">
                          {names.length === 0 ? 'no allowed agent' : names.join(', ')}
                        </span>{' '}
                        · {lens}
                      </Tag>
                    );
                  })
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Sub>
  );
};

export const Review = ({ page }: { readonly page: BoardPlanPageView }): ReactElement => {
  const { aar } = page;
  if (aar === null) {
    return (
      <Muted>
        {page.aarStartedAt === null
          ? 'Not started. The hub asks the leader for it when the last card closes.'
          : `Started ${shortDate(page.aarStartedAt)}. Waiting on the leader's answers.`}
      </Muted>
    );
  }
  const { answers } = aar;
  const quote = (text: string, source: string): ReactElement => (
    <li key={`${source}${text}`} className="grid gap-[3px] border-l-2 border-ok py-px pl-3">
      <q className="text-ui leading-[1.5] text-fg">{text}</q>
      <small className="text-meta text-faint">From the record: {source}</small>
    </li>
  );
  return (
    <>
      {'wentRight' in answers ? (
        <>
          <p className="m-0 text-label text-dim">
            <span className="font-semibold text-ok">Clean.</span> Nothing failed, escalated, blocked
            or ran out of time.
          </p>
          <Sub title="What went right">
            <ul className="m-0 grid list-none gap-2.5 p-0">
              {answers.wentRight.map((item) => (
                <li key={item.what} className="grid gap-1.5">
                  <span className="text-ui text-fg">
                    <b className="font-medium">{item.what}</b>{' '}
                    <span className="text-dim">{item.why}</span>
                  </span>
                  <ul className="m-0 grid list-none p-0">{quote(item.quote, item.source)}</ul>
                </li>
              ))}
            </ul>
          </Sub>
        </>
      ) : (
        <>
          <div className="grid gap-1 text-label text-dim">
            <span>
              <b className="font-medium text-fg">Supposed to happen:</b> {answers.supposed}
            </span>
            <span>
              <b className="font-medium text-fg">What happened:</b> {answers.happened}
            </span>
          </div>
          <Sub title="Why">
            <ul className="m-0 grid list-none gap-2.5 p-0">
              {answers.causes.map((cause) => (
                <li key={cause.cause} className="grid gap-1.5">
                  <span className="text-ui text-fg">{cause.cause}</span>
                  <ul className="m-0 grid list-none p-0">{quote(cause.quote, cause.source)}</ul>
                </li>
              ))}
            </ul>
          </Sub>
          <Sub title="Keep and change">
            <div className="grid gap-1 text-label text-dim">
              {answers.sustain.map((item) => (
                <span key={item.item}>
                  <b className="font-medium text-fg">Keep:</b> {item.item}
                </span>
              ))}
              {answers.improve.map((item) => (
                <span key={item}>
                  <b className="font-medium text-fg">Change:</b> {item}
                </span>
              ))}
            </div>
          </Sub>
        </>
      )}
      <Muted>Recorded by the leader on {shortDate(aar.submittedAt)}.</Muted>
    </>
  );
};

/** The plan's status line: its status, how far its cards are, and what is blocked, checking, live. */
export const PlanMeta = ({
  plan,
  progress,
}: {
  readonly plan: BoardPlanView;
  readonly progress: Progress;
}): ReactElement => (
  <>
    <StatusPill status={plan.status} />
    <Prog progress={progress}>
      {progress.done} of {progress.total} cards done
    </Prog>
    {progress.blocked > 0 ? <Mark tone="blk">{progress.blocked} blocked</Mark> : null}
    {progress.verifying > 0 ? (
      <Mark tone="ver">
        <Spin />
        {progress.verifying} verifying
      </Mark>
    ) : null}
    {progress.live > 0 ? (
      <Mark tone="live">
        <LiveDot />
        {progress.live} in progress
      </Mark>
    ) : null}
  </>
);

/** The plan's level, style, rigor and parent, the parent a link that picks it. */
export const PlanFacts = ({
  plan,
  parent,
  onGo,
}: {
  readonly plan: BoardPlanView;
  readonly parent: PlanNode | undefined;
  readonly onGo: Go;
}): ReactElement => (
  <dl className="m-0 mt-0.5 flex flex-wrap gap-x-[22px] gap-y-1.5 max-[720px]:gap-x-[18px] max-[720px]:gap-y-2">
    {[
      ['Level', levelWord(plan)],
      ['Style', styleWord(plan)],
      ['Rigor', rigorWord(plan)],
    ].map(([term, value]) =>
      value === null ? null : (
        <div key={term} className="grid min-w-0 gap-[3px]">
          <dt className="text-micro leading-none text-faint">{term}</dt>
          <dd className="m-0 text-label leading-[1.3] font-medium">{value}</dd>
        </div>
      ),
    )}
    {parent === undefined ? null : (
      <div className="grid min-w-0 gap-[3px]">
        <dt className="text-micro leading-none text-faint">Parent</dt>
        <dd className="m-0 text-label leading-[1.3] font-medium">
          <GoLink onGo={() => onGo(parent.key)}>
            {planLabel(parent.plan)} {parent.plan.title}
          </GoLink>
        </dd>
      </div>
    )}
  </dl>
);
