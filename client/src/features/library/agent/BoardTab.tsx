import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Field } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { statusColour, statusLabels } from '@/lib/cards';
import type { TaskStatus } from '@shared/validation/Board';
import { boardScopes, taskStatuses, watchKinds } from '@shared/validation/Board';

import type { AgentDraft } from '../logic/agentDraft';
import { setMember } from '../logic/agentDraft';
import { scopeText, statusPurpose, watchText } from '../logic/boardAccess';

const aside = (text: string): ReactElement => <span className="text-meta font-normal">{text}</span>;

const Explain = ({ children }: { readonly children: string }): ReactElement => (
  <p className="m-0 max-w-[62ch] text-label leading-normal text-[color:var(--color-prose)]">
    {children}
  </p>
);

/** A line saying what a board setting ticks on the Tools tab, with the tools in bold. */
const TicksLine = ({ children }: { readonly children: ReactElement }): ReactElement => (
  <p className="m-0 flex items-center gap-2 text-small leading-normal text-dim [&_b]:font-medium [&_b]:text-[color:var(--color-prose)]">
    <svg
      aria-hidden="true"
      viewBox="0 0 10 11"
      width={9}
      height={10}
      className="flex-none fill-faint"
    >
      <path d="M1.5 4.9V2.7L3 .5h4L8.5 2.7v2.2H10V11H0V4.9h2.8V3.1l1-1.2h2.4l1 1.2v1.8H1.5Z" />
    </svg>
    <span>{children}</span>
  </p>
);

/**
 * The agent's task board settings: what it watches after a handoff, which cards it can read, and
 * which statuses it may move and edit anyone's cards in. The tools these settings hold are ticked
 * and locked on the Tools tab.
 */
export const BoardTab = ({
  draft,
  dispatchOn,
  onDraftChange,
  onOpenTools,
}: {
  readonly draft: AgentDraft;
  /** Whether the draft has Org Dispatch, the only way a card is handed off. */
  readonly dispatchOn: boolean;
  readonly onDraftChange: (draft: AgentDraft) => void;
  readonly onOpenTools: () => void;
}): ReactElement => {
  const toggle = (status: TaskStatus, tick: boolean): void =>
    onDraftChange({ ...draft, boardGrants: setMember(draft.boardGrants, status, tick) });
  return (
    <div className="grid content-start gap-[26px]">
      <Field label="Default watch" aside={aside('what it hears about after it hands off a card')}>
        {() => (
          <div className="grid gap-2">
            <SegmentedControl
              aria-label="Default watch"
              segments={watchKinds.map((kind) => ({
                value: kind,
                label: <span className="font-mono">{kind}</span>,
              }))}
              value={draft.defaultWatch}
              onValueChange={(defaultWatch) => onDraftChange({ ...draft, defaultWatch })}
            />
            <Explain>{watchText[draft.defaultWatch]}</Explain>
            {dispatchOn ? null : (
              <div
                role="status"
                className="flex max-w-[62ch] flex-wrap items-center gap-2.5 rounded-control bg-warn-wash px-2.5 py-2 text-label leading-normal text-[color:var(--color-prose)] ring-1 ring-warn-hair ring-inset [&_b]:font-medium [&_b]:text-fg"
              >
                <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-warn" />
                <span className="min-w-0 flex-1">
                  <b>Org Dispatch</b> is not ticked, so it never hands a card off and this has no
                  effect.
                </span>
                <Button variant="ghost" size="sm" className="text-acc!" onClick={onOpenTools}>
                  Open Tools
                </Button>
              </div>
            )}
          </div>
        )}
      </Field>

      <Field label="Read access" aside={aside('which cards it can see')}>
        {() => (
          <div className="grid gap-2">
            <SegmentedControl
              aria-label="Read access"
              segments={boardScopes.map((scope) => ({
                value: scope,
                label: <span className="font-mono">{scope}</span>,
              }))}
              value={draft.boardScope}
              onValueChange={(boardScope) => onDraftChange({ ...draft, boardScope })}
            />
            <Explain>{scopeText[draft.boardScope]}</Explain>
            {draft.boardScope === 'all' ? (
              <TicksLine>
                <>
                  Ticks <b>Board Read</b> and <b>Board Read Task</b> on the Tools tab, locked while
                  read access is all.
                </>
              </TicksLine>
            ) : null}
          </div>
        )}
      </Field>

      <Field label="Edit access" aside={aside("move and edit anyone's cards in these statuses")}>
        {() => (
          <div className="grid gap-2">
            <Explain>
              It can already move its own cards and, as a lead, the cards of agents it leads. A
              grant covers everyone else's cards in that status. Starting work stays with the
              assignee, and cards waiting on you only move when you answer.
            </Explain>
            {draft.boardGrants.length === 0 ? null : (
              <TicksLine>
                <>
                  Ticks <b>Board Read</b>, <b>Board Read Task</b> and <b>Board Move Task</b> on the
                  Tools tab, locked while any grant stands.
                </>
              </TicksLine>
            )}
            <div role="group" aria-label="Edit access" className="border-t border-line">
              {taskStatuses.map((status) => {
                const on = draft.boardGrants.includes(status);
                return (
                  <label
                    key={status}
                    className={`grid cursor-pointer grid-cols-[22px_minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 border-b border-line px-1 py-[9px] hover:bg-surface min-[900px]:grid-cols-[22px_130px_minmax(0,1fr)] ${on ? 'bg-acc-wash' : ''}`}
                  >
                    <Checkbox
                      checked={on}
                      aria-label={statusLabels[status]}
                      onCheckedChange={(tick) => toggle(status, tick)}
                    />
                    <span className="flex items-center gap-2 text-ui">
                      <i
                        aria-hidden="true"
                        style={{ backgroundColor: statusColour[status] }}
                        className="size-[7px] flex-none rounded-full"
                      />
                      {statusLabels[status]}
                    </span>
                    <span className="col-start-2 text-label text-dim min-[900px]:col-start-3">
                      {statusPurpose[status]}
                    </span>
                  </label>
                );
              })}
            </div>
            <p className="m-0 text-label text-dim">
              {draft.boardGrants.length === 0 ? (
                'No grants: it moves only its own cards and the cards of agents it leads.'
              ) : (
                <>
                  <b className="font-medium text-fg">{draft.boardGrants.length}</b> of{' '}
                  {taskStatuses.length} statuses granted
                </>
              )}
            </p>
          </div>
        )}
      </Field>
    </div>
  );
};
