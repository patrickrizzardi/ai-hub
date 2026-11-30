import type { CSSProperties, ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Panel } from '@/components/ui/Panel';
import { cx } from '@/lib/cx';

import { AgentMark } from '../../board/components/Atoms';
import type { Agent } from '../../library/api/types';
import { useAgents } from '../../library/api/queries';
import { Tag } from '../../plan/components/Atoms';
import { useOrgVerifiers, usePutOrgVerifiers } from '../api/queries';
import type { OrgView } from '../OrgHeader';
import { OrgHeader } from '../OrgHeader';
import { FailRule } from './FailRule';

/** The most agents the org's list can hold (shared/validation/Org.ts OrgVerifiersPutSchema). */
const MAX_VERIFIERS = 50;

/** Where an agent's lens is set: the Library's editor, on its Board tab. */
export const lensPath = (agentId: number): string =>
  `/library?section=agents&id=${agentId}&tab=board`;

/** A coloured state chip with its dot: Live, Never runs, a plan's "not in this project". */
export const VerifierState = ({
  tone,
  children,
}: {
  readonly tone: 'ok' | 'warn' | 'faint';
  readonly children: ReactNode;
}): ReactElement => (
  <span
    style={{ '--c': `var(--color-${tone})` } as CSSProperties}
    className="inline-flex flex-none items-center gap-1.5 rounded-chip bg-[color-mix(in_srgb,var(--c)_13%,transparent)] py-1 pr-[7px] pl-1.5 text-micro leading-none font-medium whitespace-nowrap text-(--c) before:size-1.5 before:rounded-round before:bg-(--c) before:content-['']"
  >
    {children}
  </span>
);

const Count = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <b className="font-mono text-micro font-semibold text-fg">{children}</b>
);

const rowGrid =
  'grid grid-cols-[minmax(0,1.4fr)_150px_minmax(0,1.5fr)_32px] items-center gap-x-3.5 gap-y-1.5 border-t border-line py-[9px] pr-2.5 pl-3 text-ui max-[720px]:grid-cols-[auto_minmax(0,1fr)_40px] max-[720px]:gap-x-2.5 max-[720px]:gap-y-[7px] max-[720px]:py-[11px] max-[720px]:pr-2 max-[720px]:[grid-template-areas:"who_who_rm"_"lens_why_rm"]';

const Row = ({
  agent,
  disabled,
  onRemove,
}: {
  readonly agent: Agent;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}): ReactElement => (
  <li className={rowGrid}>
    <span className="flex min-w-0 items-center gap-2 max-[720px]:[grid-area:who]">
      <AgentMark name={agent.name} hideName />
      <span className="overflow-hidden text-ellipsis whitespace-nowrap">{agent.name}</span>
    </span>
    <span className="max-[720px]:[grid-area:lens]">
      {agent.verifierLens === null ? (
        <Tag tone="none">no lens</Tag>
      ) : (
        <Tag tone="lens">{agent.verifierLens}</Tag>
      )}
    </span>
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 max-[720px]:[grid-area:why]">
      {agent.verifierLens === null ? (
        <>
          <VerifierState tone="warn">Never runs</VerifierState>
          <small className="text-small leading-normal text-dim">
            Allowed, but with no lens it is never launched.
          </small>
          <Link to={lensPath(agent.id)} className="text-label whitespace-nowrap text-acc">
            Set a lens
          </Link>
        </>
      ) : (
        <VerifierState tone="ok">Live</VerifierState>
      )}
    </span>
    <span className="max-[720px]:self-start max-[720px]:[grid-area:rm]">
      <button
        type="button"
        title={`Remove ${agent.name}`}
        aria-label={`Remove ${agent.name}`}
        disabled={disabled}
        onClick={onRemove}
        className="grid size-7 place-items-center rounded-control border-0 bg-transparent text-faint hover:bg-surface-3 hover:text-crit disabled:cursor-not-allowed disabled:opacity-40 max-[720px]:size-10"
      >
        <Icon name="close" size={13} strokeWidth={1.8} />
      </button>
    </span>
  </li>
);

const PickRow = ({
  agent,
  disabled,
  onPick,
}: {
  readonly agent: Agent;
  readonly disabled: boolean;
  readonly onPick: () => void;
}): ReactElement => (
  <button
    type="button"
    disabled={disabled}
    onClick={onPick}
    className="flex w-full items-center gap-[9px] border-0 bg-transparent px-3 py-2 text-left text-ui text-fg hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 max-[720px]:min-h-11"
  >
    <AgentMark name={agent.name} hideName />
    <span className="min-w-0 flex-1">{agent.name}</span>
    {agent.verifierLens === null ? (
      <span className="text-meta whitespace-nowrap text-warn">
        Won&apos;t run until it has a lens
      </span>
    ) : (
      <Tag tone="lens">{agent.verifierLens}</Tag>
    )}
  </button>
);

const Picker = ({
  agents,
  disabled,
  onPick,
  onClose,
}: {
  /** The owner's agents not on the list yet. */
  readonly agents: ReadonlyArray<Agent>;
  readonly disabled: boolean;
  readonly onPick: (id: number) => void;
  readonly onClose: () => void;
}): ReactElement => {
  const [find, setFind] = useState('');
  const shown = agents.filter((agent) =>
    agent.name.toLowerCase().includes(find.trim().toLowerCase()),
  );
  const withLens = shown.filter((agent) => agent.verifierLens !== null);
  const noLens = shown.filter((agent) => agent.verifierLens === null);
  const group = (title: string, list: ReadonlyArray<Agent>): ReactElement | null =>
    list.length === 0 ? null : (
      <div role="group" aria-label={title}>
        <h4 className="m-0 px-3 pt-[9px] pb-1 text-micro leading-[1.3] font-medium text-faint">
          {title}
        </h4>
        {list.map((agent) => (
          <PickRow
            key={agent.id}
            agent={agent}
            disabled={disabled}
            onPick={() => onPick(agent.id)}
          />
        ))}
      </div>
    );
  return (
    <div className="max-w-[520px] overflow-hidden rounded-control bg-surface-2 shadow-[inset_0_0_0_1px_var(--color-line-strong),0_12px_32px_rgb(0_0_0/0.45)] max-[720px]:max-w-none">
      <div className="flex items-center gap-2 border-b border-line px-3 py-[9px] text-faint">
        <Icon name="search" size={13} strokeWidth={1.8} />
        <input
          // the picker opens on a click of Add agent, so typing to find one is the next step
          // oxlint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          value={find}
          onChange={(event) => setFind(event.target.value)}
          placeholder="Find an agent"
          aria-label="Find an agent"
          className="min-w-0 flex-1 border-0 bg-transparent text-ui text-fg outline-none placeholder:text-placeholder"
        />
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="grid size-7 place-items-center rounded-control border-0 bg-transparent text-faint hover:bg-surface-3 hover:text-fg"
        >
          <Icon name="close" size={13} strokeWidth={1.8} />
        </button>
      </div>
      {group('With a lens', withLens)}
      {group('No lens yet', noLens)}
      {shown.length === 0 ? (
        <p className="m-0 px-3 pt-2.5 text-small text-faint">
          {agents.length === 0 ? 'Every agent is on the list.' : 'No agent matches.'}
        </p>
      ) : null}
      <p className="m-0 px-3 pt-2 pb-[11px] text-small leading-normal text-faint">
        Two agents with the same lens both check a card that asks for it.
      </p>
    </div>
  );
};

const AddButton = ({
  disabled,
  onClick,
}: {
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactElement => (
  <Button size="sm" disabled={disabled} onClick={onClick} className="max-[720px]:min-h-10">
    <Icon name="plus" size={14} strokeWidth={1.8} />
    Add agent
  </Button>
);

/**
 * The Org page's Verifiers view: the agents the org allows to verify finished cards (GET and PUT
 * /org/verifiers), each with its lens and whether it can run. Adding or removing one saves the
 * whole list at once; there is no Save. A plan with a list of its own replaces this one for its
 * cards (the Plan tab).
 */
export const VerifiersView = ({
  onViewChange,
}: {
  readonly onViewChange: (view: OrgView) => void;
}): ReactElement => {
  const org = useOrgVerifiers();
  const agents = useAgents();
  const save = usePutOrgVerifiers();
  const [adding, setAdding] = useState(false);
  const byId = new Map((agents.data ?? []).map((agent) => [agent.id, agent]));
  // an id whose agent the client no longer holds is neither shown nor sent back
  const listed = (org.data?.verifierAgentIds ?? []).flatMap((id) => {
    const agent = byId.get(id);
    return agent === undefined ? [] : [agent];
  });
  const ids = listed.map((agent) => agent.id);
  const live = listed.filter((agent) => agent.verifierLens !== null);
  const lenses = [...new Set(live.map((agent) => agent.verifierLens ?? ''))].sort();
  const unlisted = [...byId.values()]
    .filter((agent) => !ids.includes(agent.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const full = ids.length >= MAX_VERIFIERS;
  const busy = save.isPending;
  const loaded = org.isSuccess && agents.isSuccess;
  const write = (next: ReadonlyArray<number>): void => save.mutate(next);
  const picker = adding ? (
    <Picker
      agents={unlisted}
      disabled={busy || full}
      onPick={(id) => write([...ids, id])}
      onClose={() => setAdding(false)}
    />
  ) : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <OrgHeader
        view="verifiers"
        onViewChange={onViewChange}
        chips={
          loaded ? (
            <>
              <Badge className="px-[7px] py-1 text-micro">
                <Count>{ids.length}</Count> allowed
              </Badge>
              {ids.length === 0 ? null : (
                <Badge className="px-[7px] py-1 text-micro">
                  <Count>{live.length}</Count> live
                </Badge>
              )}
            </>
          ) : null
        }
        note="Who may check a finished card before it reaches done"
      />
      <Panel tone="work" aria-label="Verifiers" className="flex-1">
        <div className="grid min-h-0 max-w-[940px] flex-1 content-start gap-4 overflow-auto px-4 pt-[18px] pb-16 max-[720px]:px-3 max-[720px]:pt-3.5 max-[720px]:pb-12">
          <div>
            <h2 className="m-0 mb-1 text-[15px] leading-[1.3] font-semibold">Verifiers</h2>
            <p className="m-0 max-w-[72ch] text-ui leading-normal text-dim">
              When a card finishes, every agent here whose lens the card asks for checks the
              worker&apos;s claims, one fresh session each. All pass: the card moves to done. Any
              fail: it goes back to the worker&apos;s leader with the findings. Plans use this list
              unless they set their own.
            </p>
          </div>

          <FailRule />

          {save.isError ? (
            <p role="alert" className="m-0 text-label text-crit">
              The list was not saved: {save.error.message}
            </p>
          ) : null}

          {loaded ? null : (
            <p className="m-0 text-ui text-dim">
              {org.isError || agents.isError ? 'The list could not be read.' : 'Reading the list…'}
            </p>
          )}

          {loaded && ids.length > 0 ? (
            <div className="overflow-hidden rounded-control bg-surface shadow-[inset_0_0_0_1px_var(--color-line)]">
              <div
                aria-hidden="true"
                className={cx(
                  rowGrid,
                  'border-t-0 bg-rail py-2 text-meta leading-[1.3] font-medium text-faint max-[720px]:hidden',
                )}
              >
                <span>Agent</span>
                <span>Lens</span>
                <span>Status</span>
                <span />
              </div>
              <ul aria-label="Allowed verifiers" className="m-0 list-none p-0">
                {listed.map((agent) => (
                  <Row
                    key={agent.id}
                    agent={agent}
                    disabled={busy}
                    onRemove={() => write(ids.filter((id) => id !== agent.id))}
                  />
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-t border-line bg-rail px-3 py-2.5">
                <AddButton disabled={full} onClick={() => setAdding(true)} />
                <span className="font-mono text-meta leading-none font-medium text-faint">
                  {ids.length} of {MAX_VERIFIERS}
                </span>
                <span className="flex-1" />
                <span className="text-small leading-normal text-faint">
                  Each change saves the whole list at once.
                </span>
              </div>
            </div>
          ) : null}

          {loaded && ids.length === 0 ? (
            <div className="grid justify-items-start gap-2.5 rounded-control bg-bg px-5 py-[26px] shadow-[inset_0_0_0_1px_var(--color-line)]">
              <h3 className="m-0 text-body leading-[1.3] font-semibold">No verifiers allowed</h3>
              <p className="m-0 max-w-[62ch] text-ui leading-normal text-dim">
                Planning offers no lenses, so every card finishes the way it always has: its leader
                checks it alone. Add an agent that has a lens to have finished cards checked
                independently.
              </p>
              <AddButton disabled={false} onClick={() => setAdding(true)} />
            </div>
          ) : null}

          {picker}

          {lenses.length === 0 ? null : (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-label text-dim">
              <span>Lenses planning can pick from:</span>
              {lenses.map((lens) => (
                <Tag key={lens} tone="lens">
                  {lens}
                </Tag>
              ))}
            </div>
          )}
          <p className="m-0 text-small leading-normal text-faint">
            Cards keep the lenses they were planned with. Who checks them is read from the list when
            each card finishes, so a change here applies to cards already on the board.
          </p>
        </div>
      </Panel>
    </div>
  );
};
