import type { FormEvent, ReactElement } from 'react';
import { useId, useState } from 'react';

import type { BrowserAllowedHostView } from '@shared/validation/BrowserAllowedHost';

import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { TextInput } from '@/components/ui/TextInput';
import { ZoneHeader } from '@/components/ui/ZoneHeader';

import {
  useAddBrowserHost,
  useBrowserHosts,
  useDeleteBrowserHost,
  useUpdateBrowserHost,
} from '../api/queries';
import { entryText, failureText } from '../logic/entryText';

const EXAMPLE_ENTRY = '*.talodeals.com';
const mono = 'font-mono';
const phoneTarget = 'max-sm:min-h-11';

type Place = 'add' | number;

interface Problem {
  readonly place: Place;
  readonly message: string;
}

const ProblemLine = ({
  id,
  problem,
}: {
  readonly id: string;
  readonly problem: string | null;
}): ReactElement | null =>
  problem === null ? null : (
    <div id={id} role="alert" className="text-small leading-[1.4] text-crit">
      {problem}
    </div>
  );

const HostRow = ({
  row,
  projectId,
  problem,
  onProblem,
}: {
  readonly row: BrowserAllowedHostView;
  readonly projectId: number;
  readonly problem: string | null;
  readonly onProblem: (next: Problem | null) => void;
}): ReactElement => {
  const update = useUpdateBrowserHost(projectId);
  const remove = useDeleteBrowserHost(projectId);
  const [draft, setDraft] = useState<string | null>(null);
  const errorId = useId();
  const text = entryText(row);
  const busy = update.isPending || remove.isPending;
  const save = (): void => {
    if (draft === null || busy) {
      return;
    }
    onProblem(null);
    update.mutate(
      { hostId: row.id, host: draft },
      {
        onSuccess: () => setDraft(null),
        onError: (error) => onProblem({ place: row.id, message: failureText(error) }),
      },
    );
  };
  const cancel = (): void => {
    setDraft(null);
    onProblem(null);
  };
  return (
    <li className="grid gap-1.5 px-3.5 py-2.5">
      {draft === null ? (
        <div key="viewing" className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <b
            className={`${mono} min-w-0 flex-1 text-row leading-[1.3] font-medium [overflow-wrap:anywhere]`}
          >
            {text}
          </b>
          <span className="flex gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className={phoneTarget}
              aria-label={`Edit ${text}`}
              disabled={busy}
              onClick={() => {
                onProblem(null);
                setDraft(text);
              }}
            >
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className={phoneTarget}
              aria-label={`Remove ${text}`}
              disabled={busy}
              onClick={() => {
                onProblem(null);
                remove.mutate(row.id, {
                  onError: (error) => onProblem({ place: row.id, message: failureText(error) }),
                });
              }}
            >
              Remove
            </Button>
          </span>
        </div>
      ) : (
        <div key="editing" className="flex gap-2 max-sm:flex-col">
          <TextInput
            aria-label={`Host for ${text}`}
            aria-invalid={problem !== null}
            aria-describedby={problem === null ? undefined : errorId}
            autoComplete="off"
            spellCheck={false}
            value={draft}
            readOnly={busy}
            className={`${mono} min-w-0 flex-1 max-sm:h-11 max-sm:text-[16px]`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                save();
              } else if (event.key === 'Escape') {
                cancel();
              }
            }}
          />
          <span className="flex gap-1.5">
            <Button size="sm" className={phoneTarget} disabled={busy} onClick={save}>
              {update.isPending ? 'Saving…' : 'Save'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className={phoneTarget}
              disabled={busy}
              onClick={cancel}
            >
              Cancel
            </Button>
          </span>
        </div>
      )}
      <ProblemLine id={errorId} problem={problem} />
    </li>
  );
};

const AddHost = ({
  projectId,
  problem,
  onProblem,
}: {
  readonly projectId: number;
  readonly problem: string | null;
  readonly onProblem: (next: Problem | null) => void;
}): ReactElement => {
  const add = useAddBrowserHost(projectId);
  const [text, setText] = useState('');
  const inputId = useId();
  const errorId = useId();
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (add.isPending) {
      return;
    }
    onProblem(null);
    add.mutate(text, {
      onSuccess: () => setText(''),
      onError: (error) => onProblem({ place: 'add', message: failureText(error) }),
    });
  };
  return (
    <form className="flex flex-col gap-2" onSubmit={submit} noValidate>
      <label htmlFor={inputId} className="text-label font-medium text-dim">
        Add an outside host
      </label>
      <div className="flex gap-2 max-sm:flex-col">
        <TextInput
          id={inputId}
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder={EXAMPLE_ENTRY}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? undefined : errorId}
          value={text}
          className={`${mono} min-w-0 flex-1 max-sm:h-11 max-sm:text-[16px]`}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" size="sm" className={phoneTarget} disabled={add.isPending}>
          {add.isPending ? 'Adding…' : 'Add host'}
        </Button>
      </div>
      <ProblemLine id={errorId} problem={problem} />
    </form>
  );
};

export const BrowserHosts = ({
  projectId,
  projectName,
}: {
  readonly projectId: number;
  readonly projectName: string;
}): ReactElement => {
  const hosts = useBrowserHosts(projectId);
  const [problem, setProblem] = useState<Problem | null>(null);
  const problemAt = (place: Place): string | null =>
    problem?.place === place ? problem.message : null;
  return (
    <section aria-labelledby="t-browser" className="flex flex-col gap-3.5">
      <ZoneHeader
        id="t-browser"
        tone="sealed"
        icon="globe"
        title="Browser drives"
        description={`Outside hosts a browser drive of ${projectName} may open. Agents cannot change this list.`}
      />
      <p className="m-0 text-small leading-[1.45] text-dim">
        Empty means drives open only the app in the sandbox. A host listed here lets drives open
        every page of that site, so a drive proves whatever is deployed there, not this project’s
        pull request code. An entry that starts with <span className={mono}>*.</span>, such as{' '}
        <span className={mono}>{EXAMPLE_ENTRY}</span>, covers that site and all its subdomains. Add
        a port after a colon (<span className={mono}>dev.example.com:8443</span>) if it is not 443;
        only https is opened.
      </p>
      {hosts.isPending ? <Spinner className="m-auto" label="Loading the outside hosts" /> : null}
      {hosts.isError ? (
        <p role="alert" className="m-0 text-ui text-crit">
          The outside hosts could not be loaded: {hosts.error.message}
        </p>
      ) : null}
      {hosts.data === undefined ? null : (
        <>
          {hosts.data.length === 0 ? (
            <div className="rounded-control bg-panel px-3.5 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
              No outside hosts: drives open only the app in the sandbox.
            </div>
          ) : (
            <ul
              aria-label={`Outside hosts of ${projectName}`}
              className="m-0 list-none divide-y divide-line overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset"
            >
              {hosts.data.map((row) => (
                <HostRow
                  key={row.id}
                  row={row}
                  projectId={projectId}
                  problem={problemAt(row.id)}
                  onProblem={setProblem}
                />
              ))}
            </ul>
          )}
          <AddHost projectId={projectId} problem={problemAt('add')} onProblem={setProblem} />
        </>
      )}
    </section>
  );
};
