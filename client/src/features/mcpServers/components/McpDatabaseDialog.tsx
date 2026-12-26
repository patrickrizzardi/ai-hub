import type { ReactElement, ReactNode } from 'react';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog, FocusReturnContext } from '@/components/ui/Dialog';
import type { McpServerView } from '@shared/validation/McpServer';

import { ServerDialog } from '../../hostAccess/components/ServerDialog';
import { joinNotices } from '../../secrets/components/dialogParts';
import type { DatabaseDraft } from '../logic/databaseDraft';
import { databaseKindWords } from '../logic/databaseDraft';
import { firstFocusableOf, useDatabaseEntry } from '../logic/useDatabaseEntry';
import { McpDatabaseFields } from './McpDatabaseFields';
import { McpRefusalBox } from './McpRefusalBox';
import { TextField } from './McpServerFields';

const addDescription =
  'A database agents can query through the hub. The hub holds the password and connects for the agent, so agents never hold it.';
const editDescription =
  'Change where it is or how the hub signs in, or delete it. A change to the route, host, port, database, user, password or TLS clears its last Test.';

const primaryWordsOf = (saving: boolean, adding: boolean): string => {
  if (saving) {
    return 'Saving…';
  }
  return adding ? 'Add database' : 'Save';
};

export const McpDatabaseDialog = ({
  server,
  draft,
  onDraftChange,
  kindField,
  focusOn,
  onClose,
}: {
  readonly server: McpServerView | null;
  readonly draft: DatabaseDraft;
  readonly onDraftChange: (change: Partial<DatabaseDraft>) => void;
  readonly kindField: ReactNode;
  readonly focusOn?: ((root: HTMLElement) => HTMLElement | null) | undefined;
  readonly onClose: () => void;
}): ReactElement => {
  const adding = server === null;
  const entry = useDatabaseEntry({ server, draft, onDraftChange, onClose });
  const [addingBastion, setAddingBastion] = useState(false);
  const bastionTrigger = useRef<HTMLElement | null>(null);
  const openBastionDialog = (): void => {
    bastionTrigger.current = firstFocusableOf(entry.body.current, 'bastion');
    setAddingBastion(true);
  };
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => (open ? undefined : onClose())}
        title={adding ? `Add ${databaseKindWords[draft.kind]} database` : `Edit ${server.name}`}
        description={adding ? addDescription : editDescription}
        busy={entry.saving || entry.removing}
        tallForm
        focusFirstField
        focusOn={focusOn}
        footer={
          <>
            {adding ? null : entry.deletion.button}
            <Button variant="ghost" disabled={entry.saving} onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={!entry.savable}
              aria-disabled={entry.saving || entry.removing}
              onClick={entry.save}
            >
              {primaryWordsOf(entry.saving, adding)}
            </Button>
          </>
        }
        notice={joinNotices(
          adding ? null : entry.deletion.notice,
          entry.refusal.footMessage === null ? undefined : (
            <McpRefusalBox message={entry.refusal.footMessage} />
          ),
          entry.removeError === null ? undefined : <McpRefusalBox message={entry.removeError} />,
        )}
      >
        <div ref={entry.body} className="contents">
          <div data-field="name" className="min-w-0">
            <TextField
              label="Name"
              narrow
              value={draft.name}
              onChange={(name) => entry.change({ name })}
              error={entry.problems.name ?? null}
              placeholder="prod_orders"
              hint={`Lowercase letters, digits and “_”, starting with a letter. Agents see its tool as mcp__${draft.name === '' ? 'name' : draft.name}__query.`}
            />
          </div>
          {kindField}
          <McpDatabaseFields
            draft={draft}
            stored={server}
            problems={entry.problems}
            passwordProblem={entry.refusal.passwordProblem}
            onChange={entry.change}
            onAddServer={openBastionDialog}
          />
        </div>
      </Dialog>
      {addingBastion ? (
        <FocusReturnContext.Provider value={bastionTrigger}>
          <ServerDialog
            server={null}
            asBastion={{
              onTrusted: (added) =>
                entry.change({ route: 'bastion', bastionServerId: String(added.id) }),
            }}
            onClose={() => setAddingBastion(false)}
            onSaved={() => undefined}
          />
        </FocusReturnContext.Provider>
      ) : null}
    </>
  );
};
