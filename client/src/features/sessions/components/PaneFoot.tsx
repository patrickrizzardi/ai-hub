import type { ReactElement } from 'react';

import { Composer } from '@/components/ui/Composer';

import { AgentVerbs } from '../../agentControls/components/AgentVerbs';
import type { SessionView } from '../api/types';
import { useStuckComposer } from '../walkthroughs/useStuckComposer';

const Note = ({ children }: { readonly children: string }): ReactElement => (
  <div className="flex-none border-t border-line px-3 py-3 text-ui text-dim">{children}</div>
);

/**
 * The foot of the pane: the selected agent's own message box, with that agent's Pause, Stop and Kill. The conductor
 * (the session itself) and a finished agent show a note in its place.
 */
export const PaneFoot = ({
  session,
  agent,
  isRoot,
  active,
  draft,
  onDraftChange,
  onSend,
  phone = false,
}: {
  readonly session: SessionView;
  readonly agent: string;
  readonly isRoot: boolean;
  readonly active: boolean;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly onSend: () => void;
  readonly phone?: boolean;
}): ReactElement => {
  const stuck = useStuckComposer(session.id);
  if (isRoot) {
    return <Note>This is your main chat. Message it from the box in the middle.</Note>;
  }
  // a paused agent is not finished: it keeps its box, and Resume
  if (!active && session.pause === 'none') {
    return (
      <Note>{`${agent} has finished. Its session stays open: Open full to pick it up again.`}</Note>
    );
  }
  if (phone) {
    return (
      <Composer
        variant="phone"
        label={`Message ${agent}`}
        placeholder={`Message ${agent}`}
        value={draft}
        onValueChange={onDraftChange}
        onSend={onSend}
        attachments={stuck.slot(null)}
        hasAttachments={stuck.active}
      />
    );
  }
  return (
    <Composer
      variant="pane"
      label={`Message ${agent}`}
      placeholder={`Message ${agent} directly. It reaches the running turn without stopping it.`}
      value={draft}
      onValueChange={onDraftChange}
      onSend={onSend}
      attachments={stuck.slot(null)}
      hasAttachments={stuck.active}
      actions={<AgentVerbs session={session} active={active} />}
    />
  );
};
