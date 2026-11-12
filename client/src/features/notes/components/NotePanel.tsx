import type { ReactElement } from 'react';
import { useState } from 'react';

import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';

import type { Agent, Project, Role } from '../../library/api/types';
import type { Note } from '../api/types';
import type { Names } from '../logic/names';
import { NoteForm } from './NoteForm';
import { NoteReadView } from './NoteReadView';
import { PanelFrame } from './PanelFrame';

export interface SavedNotice {
  readonly id: number;
  readonly version: number;
  readonly created: boolean;
}

interface NotePanelProps {
  /** 'new' opens the create form; a number opens that note. */
  readonly selection: 'new' | number;
  /** Null while the list is still loading. */
  readonly notes: ReadonlyArray<Note> | null;
  readonly agents: ReadonlyArray<Agent>;
  readonly roles: ReadonlyArray<Role>;
  readonly projects: ReadonlyArray<Project>;
  readonly names: Names;
  readonly now: Date;
  /** The agent the list is filtered to: the new note starts as that agent's. */
  readonly defaultAgentId: number | null;
  readonly saved: SavedNotice | null;
  readonly moving: boolean;
  readonly onSaved: (note: Note, created: boolean) => void;
  readonly onArchive: (note: Note) => void;
  readonly onRestore: (note: Note) => void;
  readonly onClose: () => void;
}

/** The side panel: the create form, or one note read, edited, archived or restored. Keyed by the selection. */
export const NotePanel = ({
  selection,
  notes,
  agents,
  roles,
  projects,
  names,
  now,
  defaultAgentId,
  saved,
  moving,
  onSaved,
  onArchive,
  onRestore,
  onClose,
}: NotePanelProps): ReactElement => {
  const [editing, setEditing] = useState(false);
  if (selection === 'new') {
    return (
      <NoteForm
        target={{ kind: 'create', agentId: defaultAgentId }}
        agents={agents}
        roles={roles}
        projects={projects}
        names={names}
        onSaved={onSaved}
        onCancel={onClose}
      />
    );
  }
  const note = notes?.find((one) => one.id === selection);
  if (note === undefined) {
    return (
      <PanelFrame label="Note" title="Note" onClose={onClose} footer={null}>
        {notes === null ? (
          <div className="grid place-items-center py-10">
            <Spinner label="Loading the note" />
          </div>
        ) : (
          <EmptyState
            title="This note is not in your list"
            description="It may belong to someone else, or the address may be wrong."
          />
        )}
      </PanelFrame>
    );
  }
  if (editing) {
    return (
      <NoteForm
        target={{ kind: 'edit', note }}
        agents={agents}
        roles={roles}
        projects={projects}
        names={names}
        onSaved={(savedNote, created) => {
          setEditing(false);
          onSaved(savedNote, created);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }
  return (
    <NoteReadView
      note={note}
      agents={agents}
      names={names}
      now={now}
      saved={saved?.id === note.id ? saved : null}
      busy={moving}
      onEdit={() => setEditing(true)}
      onArchive={() => onArchive(note)}
      onRestore={() => onRestore(note)}
      onClose={onClose}
    />
  );
};
