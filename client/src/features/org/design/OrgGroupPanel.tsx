import type { ReactElement } from 'react';
import { useRef, useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { TextInput } from '@/components/ui/TextInput';
import { inBackground } from '@/lib/background';

import type { OrgGroup } from '../api/types';
import { GroupLabel, Header } from '../SideHeader';
import { GroupProjects } from './GroupProjects';
import type { SeatInfo } from './Inspector';
import type { GroupTools } from './useGroupActions';

/** The side column for a selected group: rename it, see its seats, delete it. */
export const OrgGroupPanel = ({
  group,
  seats,
  tools,
}: {
  readonly group: OrgGroup;
  readonly seats: ReadonlyMap<number, SeatInfo>;
  readonly tools: GroupTools;
}): ReactElement => {
  // the draft is this form's own: a rename arriving from elsewhere never wipes what is being typed
  const [draft, setDraft] = useState(group.name);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const members = [...seats.values()].filter((seat) => seat.groupId === group.id);
  const save = async (): Promise<void> => {
    setPending(true);
    const reason = await tools.rename(group.id, draft);
    setError(reason);
    setPending(false);
    if (reason === null) {
      // Rename goes disabled now that the name is saved, so focus stays on the field
      form.current?.querySelector<HTMLElement>('input')?.focus();
    }
  };
  return (
    <>
      <Header title={group.name} chips={<Badge>group</Badge>}>
        A labelled box drawn round its seats.{' '}
        <span className="text-fg">
          Projects linked to it reach every agent in it, including agents who join later.
        </span>
      </Header>
      <div className="min-h-0 flex-1 overflow-auto">
        <form
          ref={form}
          className="grid gap-2 border-b border-line px-3.5 py-[11px]"
          onSubmit={(event) => {
            event.preventDefault();
            inBackground(save());
          }}
        >
          <Field label="Group name">
            {(id) => (
              <TextInput id={id} value={draft} onChange={(event) => setDraft(event.target.value)} />
            )}
          </Field>
          <div>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              disabled={pending || draft.trim() === '' || draft.trim() === group.name}
            >
              Rename
            </Button>
          </div>
          {error === null ? null : <InlineNotice tone="warn">{error}</InlineNotice>}
        </form>
        <GroupLabel label="Seats in this group" count={members.length} />
        <div className="grid gap-0.5 px-3.5 pb-2 text-ui">
          {members.length > 0 ? (
            members.map((seat) => (
              <span key={seat.id} className="truncate py-1">
                {seat.name}
              </span>
            ))
          ) : (
            <p className="m-0 py-1.5 text-label text-dim">
              No seat is in this group, so it draws no box. Select a seat and pick this group.
            </p>
          )}
        </div>
        <GroupProjects group={group} seats={seats} />
        <div className="border-t border-line px-3.5 py-[11px]">
          <Button variant="danger" size="sm" onClick={() => tools.askRemove(group.id)}>
            Delete group
          </Button>
        </div>
      </div>
    </>
  );
};
