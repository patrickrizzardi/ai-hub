import type { ReactElement, ReactNode, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import { ItemId } from '@/components/ui/ItemId';
import { cx } from '@/lib/cx';

import { AgentMark } from '../../board/components/Atoms';
import { usePlanPage, usePlanPages, usePlanPlanning } from '../api/queries';
import { planKind, runsCardsAsPhases } from '../logic/labels';
import type { PlanNode, PlanTree } from '../logic/tree';
import { cardsUnder, chainOf, progressOf } from '../logic/tree';
import { Muted, Section, Tag } from './Atoms';
import { ExecutionRow, Intent, Paragraph, PlanFacts, PlanMeta, Review, Risks } from './OrderParts';
import type { Go } from './PaneParts';
import { PaneHead, WhereItSits } from './PaneParts';
import { Verifiers } from './VerifiersPart';

/*
 * A picked plan's whole order, top to bottom, under a sticky index that jumps to a section and
 * marks the one in view. Each part shows what the plan's records hold and nothing they do not.
 */

const sections = [
  ['sit', 'Situation'],
  ['mis', 'Mission'],
  ['int', 'Intent'],
  ['exe', 'Execution'],
  ['rsk', 'Risks'],
  ['sup', 'Support'],
  ['cmd', 'Command'],
  ['ms', 'Measures'],
  ['aar', 'Review'],
] as const;

type SectionId = (typeof sections)[number][0];

const OrderSection = ({
  id,
  number,
  title,
  children,
}: {
  readonly id: SectionId;
  readonly number: number;
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <Section
    data-section={id}
    className="scroll-mt-12 gap-3 py-[18px] max-[720px]:scroll-mt-[136px]"
    title={
      <>
        <span className="inline-grid size-[18px] place-items-center rounded-chip bg-surface-3 font-mono text-[10.5px] leading-none font-medium tracking-normal text-acc">
          {number}
        </span>
        <span className="text-fg">{title}</span>
      </>
    }
  >
    {children}
  </Section>
);

/** Where the sticky index ends on screen: a section above that line has been scrolled past. */
const indexBottom = (body: HTMLElement | null): number =>
  body?.querySelector('nav')?.getBoundingClientRect().bottom ?? 0;

/** Marks the section in view in the index; a jumped-to section stays marked until a hand scroll. */
const useSpy = (
  scroller: RefObject<HTMLElement | null>,
  body: RefObject<HTMLElement | null>,
  planKey: string,
  loaded: boolean,
): [SectionId | null, (id: SectionId) => void] => {
  const [current, setCurrent] = useState<SectionId | null>(null);
  const held = useRef<SectionId | null>(null);
  useEffect(() => {
    const pane = scroller.current;
    if (pane === null) {
      return undefined;
    }
    held.current = null;
    const spy = (): void => {
      if (held.current !== null) {
        setCurrent(held.current);
        return;
      }
      let cur: SectionId | null = null;
      for (const part of body.current?.querySelectorAll<HTMLElement>('[data-section]') ?? []) {
        if (part.getBoundingClientRect().top <= indexBottom(body.current) + 24) {
          cur = part.dataset['section'] as SectionId;
        }
      }
      // scrolled to the end of a pane that scrolls: the last section is the one being read
      if (
        pane.scrollHeight > pane.clientHeight &&
        pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2
      ) {
        cur = 'aar';
      }
      setCurrent(cur);
    };
    const release = (): void => {
      held.current = null;
    };
    spy();
    pane.addEventListener('scroll', spy, { passive: true });
    for (const name of ['wheel', 'touchstart', 'keydown'] as const) {
      pane.addEventListener(name, release, { passive: true });
    }
    return (): void => {
      pane.removeEventListener('scroll', spy);
      for (const name of ['wheel', 'touchstart', 'keydown'] as const) {
        pane.removeEventListener(name, release);
      }
    };
  }, [scroller, body, planKey, loaded]);
  const jump = (id: SectionId): void => {
    const pane = scroller.current;
    const part = body.current?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (pane === null || part === null || part === undefined) {
      return;
    }
    held.current = id;
    setCurrent(id);
    const offset = indexBottom(body.current) - pane.getBoundingClientRect().top;
    pane.scrollTo({
      top:
        pane.scrollTop +
        part.getBoundingClientRect().top -
        pane.getBoundingClientRect().top -
        offset,
      behavior: 'smooth',
    });
  };
  return [current, jump];
};

export const PlanPane = ({
  tree,
  node,
  onGo,
  scroller,
}: {
  readonly tree: PlanTree;
  readonly node: PlanNode;
  readonly onGo: Go;
  /** The element the pane scrolls in, which the index watches. */
  readonly scroller: RefObject<HTMLElement | null>;
}): ReactElement => {
  const { plan } = node;
  const page = usePlanPage(plan);
  const planning = usePlanPlanning(plan.id);
  const above = chainOf(tree, node.key)
    .slice(1)
    .flatMap((rung) => (rung.kind === 'plan' ? [rung] : []));
  const abovePages = usePlanPages(above.map((rung) => rung.plan));
  const body = useRef<HTMLElement>(null);
  const [current, jump] = useSpy(scroller, body, node.key, page.data !== undefined);
  const progress = progressOf(cardsUnder(tree, node.key));
  const [parent] = above;
  const { data } = page;
  return (
    <section ref={body} aria-label={plan.title}>
      <PaneHead
        eyebrow={planKind(plan, null)}
        title={plan.title}
        titleId={<ItemId id={plan.id} kind="plan" />}
        meta={<PlanMeta plan={plan} progress={progress} />}
      >
        <PlanFacts plan={plan} parent={parent} onGo={onGo} />
      </PaneHead>
      <nav
        aria-label="Sections of the order"
        className="sticky top-0 z-[3] flex flex-wrap gap-0.5 border-b border-line bg-[color-mix(in_srgb,var(--color-surface)_94%,transparent)] px-3.5 py-[7px] backdrop-blur-[8px] max-[720px]:top-12 max-[720px]:grid max-[720px]:grid-cols-5 max-[720px]:px-2.5 max-[720px]:py-1.5"
      >
        {sections.map(([id, name], at) => (
          <button
            key={id}
            type="button"
            aria-current={current === id ? 'true' : 'false'}
            onClick={() => jump(id)}
            className={cx(
              'inline-flex cursor-pointer items-center gap-[5px] rounded-chip border-0 px-2 py-1.5 text-small leading-none font-medium whitespace-nowrap max-[720px]:min-h-9 max-[720px]:justify-center max-[720px]:px-0.5 max-[720px]:text-meta',
              current === id
                ? 'bg-acc-soft text-acc'
                : 'bg-transparent text-dim hover:bg-surface-2 hover:text-fg',
            )}
          >
            <i
              className={cx(
                'font-mono text-[10px] leading-none font-medium not-italic max-[720px]:hidden',
                current === id ? 'text-acc' : 'text-faint',
              )}
            >
              {at + 1}
            </i>
            {name}
          </button>
        ))}
      </nav>
      <WhereItSits tree={tree} node={node} onGo={onGo} />
      {data === undefined ? (
        <Section>
          <Muted>{page.isError ? 'The plan could not be read.' : 'Reading the plan…'}</Muted>
        </Section>
      ) : (
        <>
          <OrderSection id="sit" number={1} title="Situation">
            <Paragraph text={data.paragraphs?.situation} missing="No situation written yet." />
          </OrderSection>
          <OrderSection id="mis" number={2} title="Mission">
            <Paragraph text={data.paragraphs?.mission} missing="No mission written yet." />
          </OrderSection>
          <OrderSection id="int" number={3} title="Intent">
            <Intent
              page={data}
              carried={above.map((rung, at) => ({ node: rung, page: abovePages[at] }))}
              onGo={onGo}
            />
          </OrderSection>
          <OrderSection id="exe" number={4} title="Execution">
            {data.paragraphs?.execution === undefined ? null : (
              <Paragraph text={data.paragraphs.execution} missing="" />
            )}
            <Muted>
              {runsCardsAsPhases(plan)
                ? 'Its cards are its phases, in dependency order.'
                : 'Its child plans, then any cards of its own in dependency order.'}
            </Muted>
            {node.children.length === 0 ? (
              <Muted>Nothing filed under it yet.</Muted>
            ) : (
              <ul className="m-0 grid list-none gap-0.5 p-0">
                {node.children.map((child) => {
                  const row = tree.nodes.get(child);
                  return row === undefined ? null : (
                    <ExecutionRow key={child} tree={tree} node={row} onGo={onGo} />
                  );
                })}
              </ul>
            )}
          </OrderSection>
          <OrderSection id="rsk" number={5} title="Risks and hard to undo">
            <Risks planning={planning.data} />
          </OrderSection>
          <OrderSection id="sup" number={6} title="Support">
            <Paragraph text={data.paragraphs?.support} missing="No support written yet." />
          </OrderSection>
          <OrderSection id="cmd" number={7} title="Command and signal">
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-4 gap-y-3 max-[720px]:grid-cols-2">
              <div className="grid min-w-0 gap-1">
                <small className="text-meta leading-none text-faint">Leads</small>
                <b className="flex text-ui font-medium">
                  {planning.data?.leader === null || planning.data === undefined ? (
                    <span className="text-small text-faint">No planning session named one</span>
                  ) : (
                    <AgentMark
                      name={planning.data.leader.name ?? `agent ${planning.data.leader.agentId}`}
                    />
                  )}
                </b>
              </div>
              <div className="grid min-w-0 gap-1">
                <small className="text-meta leading-none text-faint">Owner</small>
                <b className="flex text-ui font-medium">
                  <AgentMark name="You" patrick />
                </b>
              </div>
            </div>
            <Verifiers tree={tree} node={node} page={data} onGo={onGo} />
            {data.paragraphs?.commandSignal === undefined ? null : (
              <Paragraph text={data.paragraphs.commandSignal} missing="" />
            )}
          </OrderSection>
          <OrderSection id="ms" number={8} title="Measures">
            {data.measures.length === 0 ? (
              <Muted>No measures set.</Muted>
            ) : (
              <div className="grid gap-1.5">
                {data.measures.map((measure) => (
                  <div
                    key={`${measure.kind}${measure.text}`}
                    className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5 text-label text-dim max-[720px]:grid-cols-[minmax(0,1fr)]"
                  >
                    <Tag className="min-w-[92px] justify-center max-[720px]:min-w-0 max-[720px]:justify-self-start">
                      {measure.kind === 'effectiveness' ? 'Effectiveness' : 'Performance'}
                    </Tag>
                    <span>{measure.text}</span>
                  </div>
                ))}
              </div>
            )}
          </OrderSection>
          <OrderSection id="aar" number={9} title="After action review">
            <Review page={data} />
          </OrderSection>
        </>
      )}
    </section>
  );
};
