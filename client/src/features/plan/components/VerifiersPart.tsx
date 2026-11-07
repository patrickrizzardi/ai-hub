import type { BoardPlanPageView, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { cx } from '@/lib/cx';

import { useAgents, useProjects } from '../../library/api/queries';
import type { Agent } from '../../library/api/types';
import { useOrgVerifiers } from '../../org/api/queries';
import { FailRule } from '../../org/verifiers/FailRule';
import { VerifierState } from '../../org/verifiers/VerifiersView';
import { usePlanVerifiers } from '../api/queries';
import type { PlanNode, PlanTree } from '../logic/tree';
import { Muted, Tag } from './Atoms';
import { Sub } from './OrderParts';
import type { Go } from './PaneParts';

/* The plan's Verifiers part (PlanPane.tsx, under Command and signal), ported from
   docs/mockups/verifier-picker.html: who may verify the plan's cards, which allowed agents check
   each of its own cards, and the plain consequence when a card is left with none. */

/** "a", "a or b", "a, b or c". */
const orList = (items: ReadonlyArray<string>): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;

/** "#1", "#1 and #2", "#1, #2 and #3". */
const andList = (items: ReadonlyArray<string>): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

const VerifierTag = ({
  name,
  lens,
  missing = false,
}: {
  readonly name: string;
  readonly lens: string;
  readonly missing?: boolean;
}): ReactElement => (
  <Tag tone={missing ? 'warn' : 'lens'}>
    <b className={cx('font-sans font-medium', missing ? 'text-warn' : 'text-fg')}>{name}</b> ·{' '}
    {lens}
  </Tag>
);

const LensTag = ({ lens }: { readonly lens: string | null }): ReactElement =>
  lens === null ? <Tag tone="none">no lens</Tag> : <Tag tone="lens">{lens}</Tag>;

const Outside = ({ project }: { readonly project: string | null }): ReactElement | null =>
  project === null ? null : (
    <VerifierState tone="faint">Not in {project}: it would fail to start</VerifierState>
  );

/** What the part reads and writes, worked out once for its pieces. */
interface Lists {
  readonly page: BoardPlanPageView;
  /** The org's list, as agents the client holds. */
  readonly orgIds: ReadonlyArray<number>;
  /** The plan's own list, or null while it uses the org's. */
  readonly own: ReadonlyArray<number> | null;
  /** The agents allowed on this plan's cards: its own list's, or the org's. */
  readonly allowed: ReadonlyArray<Agent>;
  readonly everyone: ReadonlyArray<Agent>;
  /** The plan's project's name when the agent is not attached to it, so it would fail to start. */
  readonly outsideOf: (agent: Agent) => string | null;
  readonly busy: boolean;
  readonly write: (ids: ReadonlyArray<number> | null) => void;
}

const useLists = (page: BoardPlanPageView): Lists & { loaded: boolean; error: string | null } => {
  const agents = useAgents();
  const projects = useProjects();
  const org = useOrgVerifiers();
  const save = usePlanVerifiers();
  const byId = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));
  // an id whose agent the client no longer holds is neither shown nor sent back
  const known = (ids: ReadonlyArray<number>): Array<number> => ids.filter((id) => byId.has(id));
  const orgIds = known(org.data?.verifierAgentIds ?? []);
  const own = page.verifierAgentIds === null ? null : known(page.verifierAgentIds);
  const project = projects.data?.find((candidate) => candidate.id === page.projectId);
  return {
    page,
    orgIds,
    own,
    allowed: (own ?? orgIds).flatMap((id) => byId.get(id) ?? []),
    everyone: [...byId.values()],
    outsideOf: (agent) =>
      project === undefined || agent.projectIds.includes(project.id) ? null : project.name,
    busy: save.isPending,
    write: (ids) => save.mutate({ page, ids }),
    loaded: agents.isSuccess && org.isSuccess,
    error: save.isError ? save.error.message : null,
  };
};

const SourceSwitch = ({ lists, loaded }: { lists: Lists; loaded: boolean }): ReactElement => {
  const { own, orgIds, busy, write } = lists;
  const off = busy || !loaded;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <SegmentedControl
        aria-label="Verifier list"
        framed
        activation="manual"
        segments={[
          { value: 'org', label: "Org's list", disabled: off },
          {
            value: 'own',
            label: (
              <>
                This plan&apos;s own
                {own === null ? null : (
                  <em className="ml-1.5 font-mono text-micro leading-none text-acc not-italic">
                    {own.length}
                  </em>
                )}
              </>
            ),
            disabled: off,
          },
        ]}
        value={own === null ? 'org' : 'own'}
        // a plan's own list starts as a copy of the org's, so switching changes nothing yet
        onValueChange={(source) => {
          if ((source === 'org') !== (own === null)) {
            write(source === 'org' ? null : orgIds);
          }
        }}
      />
      {own === null ? (
        <Link to="/org?view=verifiers" className="text-label whitespace-nowrap text-acc">
          Edit the org&apos;s list
        </Link>
      ) : null}
    </div>
  );
};

const Explain = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 max-w-[62ch] text-label leading-[1.55] text-prose">{children}</p>
);

/** The org's list as this plan uses it: the agents on it that can run, each with its lens. */
const Inherited = ({ lists }: { lists: Lists }): ReactElement => {
  const live = lists.allowed.flatMap((agent) =>
    agent.verifierLens === null ? [] : [{ agent, lens: agent.verifierLens }],
  );
  return (
    <div className="grid gap-[7px]">
      <Explain>
        Uses the org&apos;s list as it stands when each card finishes, so a change on the Org page
        reaches this plan too.
      </Explain>
      <div className="flex flex-wrap gap-[5px]">
        {live.length === 0 ? <Muted>The org&apos;s list has no agent with a lens.</Muted> : null}
        {live.map(({ agent, lens }) => (
          <span key={agent.id} className="inline-flex flex-wrap items-center gap-[5px]">
            <VerifierTag name={agent.name} lens={lens} />
            <Outside project={lists.outsideOf(agent)} />
          </span>
        ))}
      </div>
    </div>
  );
};

/** One agent the plan's own list can hold: ticked when it is on the list. */
const Pick = ({
  agent,
  lists,
  own,
}: {
  readonly agent: Agent;
  readonly lists: Lists;
  readonly own: ReadonlyArray<number>;
}): ReactElement => (
  <label
    className={cx(
      'grid cursor-pointer grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 rounded-control bg-bg px-2.5 py-2 text-ui hover:bg-surface-2 max-[720px]:min-h-11 max-[720px]:grid-cols-[18px_minmax(0,1fr)]',
      lists.busy && 'cursor-not-allowed',
    )}
  >
    <Checkbox
      checked={own.includes(agent.id)}
      disabled={lists.busy}
      aria-label={agent.name}
      onCheckedChange={(tick) =>
        lists.write(tick ? [...own, agent.id] : own.filter((id) => id !== agent.id))
      }
    />
    <span>{agent.name}</span>
    <span className="flex flex-wrap justify-end gap-1.5 max-[720px]:col-start-2 max-[720px]:justify-start">
      <LensTag lens={agent.verifierLens} />
      {lists.orgIds.includes(agent.id) ? (
        <span className="inline-flex flex-none items-center rounded-chip bg-surface-2 px-[7px] py-1 text-micro leading-none font-medium text-dim">
          org
        </span>
      ) : null}
      <Outside project={lists.outsideOf(agent)} />
    </span>
  </label>
);

const OwnList = ({ lists, own }: { lists: Lists; own: ReadonlyArray<number> }): ReactElement => {
  const { orgIds, everyone } = lists;
  const byName = (a: Agent, b: Agent): number => a.name.localeCompare(b.name);
  // every agent with a lens, the org's first; one with no lens only while it is on the list, so it
  // can be taken off
  const offered = everyone.filter((agent) => agent.verifierLens !== null || own.includes(agent.id));
  const onOrg = (agent: Agent): boolean => orgIds.includes(agent.id);
  const ordered = [
    ...offered.filter(onOrg).sort(byName),
    ...offered.filter((agent) => !onOrg(agent)).sort(byName),
  ];
  return (
    <div className="grid gap-[7px]">
      <Explain>
        Replaces the org&apos;s list for this plan&apos;s cards only. Org agents come first; any
        agent with a lens can be ticked.
      </Explain>
      <div className="grid gap-0.5">
        {ordered.map((agent) => (
          <Pick key={agent.id} agent={agent} lists={lists} own={own} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* with nothing ticked, the consequence below carries the way back */}
        {own.length === 0 ? null : (
          <Button
            variant="secondary"
            size="sm"
            disabled={lists.busy}
            onClick={() => lists.write(null)}
            className="max-[720px]:min-h-10"
          >
            Go back to the org&apos;s list
          </Button>
        )}
        <span className="text-small leading-normal text-faint">
          Ticking none allows no verifiers on this plan.
        </span>
      </div>
    </div>
  );
};

/** The plain consequence of cards whose lenses no allowed agent carries: only their leader checks. */
const Unchecked = ({
  lists,
  cards,
}: {
  lists: Lists;
  cards: ReadonlyArray<TaskView>;
}): ReactElement | null => {
  const carried = new Set(lists.allowed.flatMap((agent) => agent.verifierLens ?? []));
  const unchecked = cards.filter(
    (card) => card.verifyLenses.length > 0 && card.verifyLenses.every((lens) => !carried.has(lens)),
  );
  if (unchecked.length === 0) {
    return null;
  }
  const missing = [...new Set(unchecked.flatMap((card) => card.verifyLenses))];
  const one = unchecked.length === 1;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-control bg-warn-soft px-[11px] py-[9px] text-label leading-normal text-prose shadow-[inset_0_0_0_1px_var(--color-warn-hair)] before:size-1.5 before:flex-none before:rounded-round before:bg-warn before:content-['']"
    >
      <span className="min-w-0 flex-1">
        <b className="font-medium text-fg">No allowed agent carries {orList(missing)},</b> the{' '}
        {missing.length === 1 ? 'lens' : 'lenses'} {one ? 'this card was' : 'these cards were'}{' '}
        planned with. When {andList(unchecked.map((card) => `#${card.id}`))}{' '}
        {one
          ? 'finishes, nobody but its leader checks it.'
          : 'finish, nobody but their leader checks them.'}
      </span>
      {lists.own === null ? null : (
        <Button
          variant="secondary"
          size="sm"
          disabled={lists.busy}
          onClick={() => lists.write(null)}
          className="max-[720px]:min-h-10"
        >
          Use the org&apos;s list
        </Button>
      )}
    </div>
  );
};

const CardRow = ({
  card,
  allowed,
  onGo,
}: {
  readonly card: TaskView;
  readonly allowed: ReadonlyArray<Agent>;
  readonly onGo: Go;
}): ReactElement => (
  <li>
    <button
      type="button"
      onClick={() => onGo(`card-${card.id}`)}
      className="grid w-full cursor-pointer grid-cols-[76px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-control border-0 bg-bg px-2.5 py-2 text-left text-label hover:bg-surface-2 max-[720px]:min-h-11 max-[720px]:grid-cols-[minmax(0,1fr)]"
    >
      <span className="font-mono text-[10.5px] leading-none font-medium text-faint">
        #{card.id}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-[5px]">
        <span className="mr-1 text-dim">{card.title}</span>
        {card.verifyLenses.length === 0 ? (
          <span className="text-small text-faint">No verifier lens: its leader verifies it</span>
        ) : null}
        {card.verifyLenses.flatMap((lens) => {
          const holders = allowed.filter((agent) => agent.verifierLens === lens);
          return holders.length === 0
            ? [<VerifierTag key={lens} name="no allowed agent" lens={lens} missing />]
            : holders.map((agent) => (
                <VerifierTag key={`${lens}-${agent.id}`} name={agent.name} lens={lens} />
              ));
        })}
      </span>
    </button>
  </li>
);

/**
 * The plan's Verifiers part: who may verify its cards (the org's list, or a list of its own that
 * replaces it, which any of the owner's agents can join), which allowed agents check each of its
 * own cards by the lenses the card asks for, and the plain consequence when a card is left with
 * none. Each change saves at once (PATCH /plans/:id verifierAgentIds); there is no Save.
 */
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
}): ReactElement => {
  const { loaded, error, ...lists } = useLists(page);
  const cards = node.children.flatMap((child) => {
    const card = tree.nodes.get(child);
    return card?.kind === 'card' ? [card.card] : [];
  });
  return (
    <>
      <Sub title="Who may verify this plan's cards">
        <SourceSwitch lists={lists} loaded={loaded} />
        {lists.own === null ? (
          <Inherited lists={lists} />
        ) : (
          <OwnList lists={lists} own={lists.own} />
        )}
        {error === null ? null : (
          <p role="alert" className="m-0 text-label text-crit">
            Not saved: {error}
          </p>
        )}
        {loaded ? <Unchecked lists={lists} cards={cards} /> : null}
      </Sub>
      {cards.length === 0 ? null : (
        <Sub
          title={
            lists.own === null
              ? "Verifiers on each card, from the org's list"
              : "Verifiers on each card, from the plan's own list"
          }
        >
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {cards.map((card) => (
              <CardRow key={card.id} card={card} allowed={lists.allowed} onGo={onGo} />
            ))}
          </ul>
        </Sub>
      )}
      <FailRule />
    </>
  );
};
