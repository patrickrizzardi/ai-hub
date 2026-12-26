import type { ReactElement } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';

import { FocusReturnContext } from '@/components/ui/Dialog';
import type { McpServerView } from '@shared/validation/McpServer';

import type { DatabaseDraft } from '../logic/databaseDraft';
import { blankDatabaseDraft, databaseDraftOf, withKind } from '../logic/databaseDraft';
import { McpDatabaseDialog } from './McpDatabaseDialog';
import type { EntryKind } from './McpKindField';
import { KindField } from './McpKindField';
import { McpServerDialog } from './McpServerDialog';

const KIND_CHOICE_SELECTOR = '[role="radio"][aria-checked="true"]';

const openingKindOf = (server: McpServerView | null): EntryKind => {
  if (server === null) {
    return 'postgres';
  }
  return server.database?.kind ?? 'remote';
};

export const McpEntryDialog = ({
  server,
  landedFailure,
  onClose,
}: {
  readonly server: McpServerView | null;
  readonly landedFailure: boolean;
  readonly onClose: () => void;
}): ReactElement => {
  const adding = server === null;
  const [remote, setRemote] = useState(openingKindOf(server) === 'remote');
  const [draft, setDraft] = useState<DatabaseDraft>(() =>
    server === null ? blankDatabaseDraft() : databaseDraftOf(server),
  );
  const [keptFocus, setKeptFocus] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!wasOpen.current && active instanceof HTMLElement) {
      opener.current = active === document.body ? null : active;
    }
    wasOpen.current = true;
  }, []);

  const kind: EntryKind = remote ? 'remote' : draft.kind;
  const pickKind = (picked: EntryKind): void => {
    setKeptFocus(true);
    if (picked === 'remote') {
      setRemote(true);
    } else {
      setRemote(false);
      setDraft((held) => withKind(held, picked));
    }
  };
  const kindField = <KindField kind={kind} onKindChange={adding ? pickKind : null} />;
  const focusOn = keptFocus
    ? (root: HTMLElement): HTMLElement | null =>
        root.querySelector<HTMLElement>(KIND_CHOICE_SELECTOR)
    : undefined;

  return (
    <FocusReturnContext.Provider value={opener}>
      {remote ? (
        <McpServerDialog
          key="remote"
          server={server}
          landedFailure={landedFailure}
          kindField={kindField}
          initialName={draft.name}
          onNameChange={(name) => setDraft((held) => ({ ...held, name }))}
          focusOn={focusOn}
          onClose={onClose}
        />
      ) : (
        <McpDatabaseDialog
          key="database"
          server={server}
          draft={draft}
          onDraftChange={(change) => setDraft((held) => ({ ...held, ...change }))}
          kindField={kindField}
          focusOn={focusOn}
          onClose={onClose}
        />
      )}
    </FocusReturnContext.Provider>
  );
};
