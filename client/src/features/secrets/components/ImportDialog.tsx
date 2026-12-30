import { plural } from '@/lib/words';
import type { ReactElement, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { BadgeTone } from '@/components/ui/Badge';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { CheckState } from '@/components/ui/Checkbox';
import { Checkbox } from '@/components/ui/Checkbox';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import type { SecretImportResult, SecretView } from '@shared/validation/Secret';

import type { Project } from '../../library/api/types';
import type { ImportItem } from '../api/queries';
import { useImportSecrets } from '../api/queries';
import { parseEnvFile } from '../logic/envFile';
import { dayMonth } from '../logic/format';
import type { ImportRow, ImportStatus } from '../logic/importRows';
import { classifyImport, importCapProblem } from '../logic/importRows';
import { Hint, KindChoice, refusalAlert } from './dialogParts';

/*
 * Import a .env file into one project. The text is pasted or read from a file here in the
 * browser, parsed as it changes, and shown one row per variable; nothing reaches the hub until
 * Import, which sends only the ticked rows. The answer judges each item on its own and is shown
 * above the preview. When every item was saved the pasted text is dropped; when the hub rejected
 * some, the text stays and only the rejected rows stay ticked, so they can be fixed and sent again.
 */

const statusLook: Readonly<Record<ImportStatus, { text: string; tone: BadgeTone }>> = {
  new: { text: 'New', tone: 'accent' },
  replace: { text: 'Replaces existing', tone: 'warn' },
  server: { text: 'Server setting', tone: 'neutral' },
  empty: { text: 'Skipped · empty', tone: 'neutral' },
  reserved: { text: 'Skipped · hub name', tone: 'neutral' },
  invalid: { text: 'Skipped · invalid', tone: 'neutral' },
};

const columns =
  'grid-cols-[15px_minmax(0,1fr)_150px_minmax(0,1fr)] max-sm:grid-cols-[15px_minmax(0,1fr)_minmax(0,1fr)]';

interface Draft {
  /** Ticks the owner changed, by variable; the rest keep the preview's own. */
  readonly ticks: Readonly<Record<string, boolean>>;
  /** Friendly names the owner changed for new rows. */
  readonly names: Readonly<Record<string, string>>;
  /**
   * Kinds the owner chose, by variable. A row not in here has not been touched: a new one imports
   * as a secret, and a replace keeps the kind the saved variable has.
   */
  readonly plain: Readonly<Record<string, boolean>>;
}

const emptyDraft: Draft = { ticks: {}, names: {}, plain: {} };

const ticked = (row: ImportRow, draft: Draft): boolean =>
  row.importable && (draft.ticks[row.envName] ?? row.ticked);

const nameOf = (row: ImportRow, draft: Draft): string =>
  draft.names[row.envName] ?? row.suggestedName;

/** The kind a row shows: the owner's choice, else the saved variable's (replace), else a secret. */
const plainOf = (row: ImportRow, draft: Draft, existing: SecretView | undefined): boolean =>
  draft.plain[row.envName] ?? (row.status === 'replace' ? (existing?.plain ?? false) : false);

/** What a row becomes: the secret it replaces, the name a new one takes, or why it is skipped. */
const Becomes = ({
  row,
  draft,
  existing,
  onName,
}: {
  readonly row: ImportRow;
  readonly draft: Draft;
  readonly existing: SecretView | undefined;
  readonly onName: (name: string) => void;
}): ReactElement => {
  if (row.status === 'replace' && existing !== undefined) {
    return (
      <span className="text-label leading-[1.35] text-dim">
        {existing.name} ·{' '}
        {existing.expiresAt === null ? `saved ${dayMonth(existing.updatedAt)}` : 'keeps its expiry'}
      </span>
    );
  }
  if (row.status === 'new' || (row.status === 'server' && ticked(row, draft))) {
    const id = `import-name-${row.envName}`;
    return (
      <span className="flex min-w-0">
        <label htmlFor={id} className="sr-only">
          Friendly name for {row.envName}
        </label>
        <TextInput
          id={id}
          value={nameOf(row, draft)}
          onChange={(event) => onName(event.target.value)}
          aria-invalid={nameOf(row, draft).trim() === '' ? true : undefined}
          className="py-[5px] text-label"
        />
      </span>
    );
  }
  return <span className="text-label leading-[1.35] text-dim">{row.reason}</span>;
};

/** The preview: one row per variable, with the select-all box in the header. */
const PreviewTable = ({
  rows,
  draft,
  onDraft,
  existing,
}: {
  readonly rows: ReadonlyArray<ImportRow>;
  readonly draft: Draft;
  readonly onDraft: (draft: Draft) => void;
  readonly existing: ReadonlyMap<string, SecretView>;
}): ReactElement => {
  const importable = rows.filter((row) => row.importable);
  const on = importable.filter((row) => ticked(row, draft)).length;
  let all: CheckState = 'indeterminate';
  if (on === 0) {
    all = false;
  } else if (on === importable.length) {
    all = true;
  }
  const tick = (envName: string, value: boolean): void =>
    onDraft({ ...draft, ticks: { ...draft.ticks, [envName]: value } });
  return (
    <div role="table" aria-label="Variables in the file" className="grid">
      <div
        role="row"
        className={cx(
          'grid h-row-head items-center gap-x-3 border-b border-line px-1 text-meta font-medium text-dim',
          columns,
        )}
      >
        <span role="columnheader" className="flex">
          <Checkbox
            checked={all}
            disabled={importable.length === 0}
            aria-label="Import all that can be imported"
            className={all === false ? 'ring-dim!' : undefined}
            onCheckedChange={(value) =>
              onDraft({
                ...draft,
                ticks: Object.fromEntries(importable.map((row) => [row.envName, value])),
              })
            }
          />
        </span>
        <span role="columnheader">Variable</span>
        <span role="columnheader" className="max-sm:sr-only">
          Status
        </span>
        <span role="columnheader">Becomes</span>
      </div>
      {rows.map((row) => {
        const isOn = ticked(row, draft);
        return (
          <div
            key={row.envName}
            role="row"
            className={cx(
              'grid min-h-[42px] items-center gap-x-3 gap-y-1 border-b border-line px-1 py-1.5 text-ui',
              columns,
              isOn && row.status === 'new' && 'bg-acc-wash',
            )}
          >
            <span role="cell" className="flex">
              <Checkbox
                checked={isOn}
                disabled={!row.importable}
                aria-label={
                  row.importable ? `Import ${row.envName}` : `${row.envName} cannot be imported`
                }
                className={isOn ? undefined : 'ring-dim!'}
                onCheckedChange={(value) => tick(row.envName, value)}
              />
            </span>
            <span
              role="cell"
              className={cx(
                'truncate font-mono text-label',
                row.importable ? 'text-acc-2' : 'text-dim',
              )}
            >
              {row.envName}
            </span>
            <span role="cell" className="max-sm:col-start-2">
              <Badge tone={statusLook[row.status].tone} size="sm">
                {statusLook[row.status].text}
              </Badge>
            </span>
            <span role="cell" className="grid min-w-0 gap-1.5 max-sm:col-span-2 max-sm:col-start-2">
              <Becomes
                row={row}
                draft={draft}
                existing={existing.get(row.envName)}
                onName={(name) =>
                  onDraft({ ...draft, names: { ...draft.names, [row.envName]: name } })
                }
              />
              {row.importable && (row.status !== 'server' || isOn) ? (
                <KindChoice
                  name={`Kind of ${row.envName}`}
                  plain={plainOf(row, draft, existing.get(row.envName))}
                  onChange={(plain) =>
                    onDraft({ ...draft, plain: { ...draft.plain, [row.envName]: plain } })
                  }
                />
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
};

const resultLook: Readonly<
  Record<SecretImportResult['status'], { text: string; tone: BadgeTone }>
> = {
  created: { text: 'Created', tone: 'ok' },
  replaced: { text: 'Replaced', tone: 'warn' },
  rejected: { text: 'Rejected', tone: 'crit' },
};

/** What the hub answered for each variable sent, in the order they were sent. */
const ResultsTable = ({
  results,
}: {
  readonly results: ReadonlyArray<SecretImportResult>;
}): ReactElement => (
  <div role="table" aria-label="What the import did" className="grid">
    <div role="row" className="sr-only">
      <span role="columnheader">Variable</span>
      <span role="columnheader">Result</span>
      <span role="columnheader">Detail</span>
    </div>
    {results.map((result) => (
      <div
        key={result.envName}
        role="row"
        className="grid min-h-[38px] grid-cols-[minmax(0,1fr)_96px_minmax(0,1.4fr)] items-center gap-x-3 border-b border-line px-1 py-1.5 text-ui max-sm:grid-cols-[minmax(0,1fr)_auto]"
      >
        <span role="cell" className="truncate font-mono text-label text-acc-2">
          {result.envName}
        </span>
        <span role="cell">
          <Badge tone={resultLook[result.status].tone} size="sm">
            {resultLook[result.status].text}
          </Badge>
        </span>
        <span role="cell" className="text-label leading-[1.35] text-dim max-sm:col-span-2">
          {result.status === 'rejected' ? result.reason : result.secret.name}
        </span>
      </div>
    ))}
  </div>
);

interface ImportDialogProps {
  readonly projects: ReadonlyArray<Project>;
  /** The project the dialog opened from; null starts on the first. */
  readonly projectId: number | null;
  readonly secrets: ReadonlyArray<SecretView>;
  readonly onClose: () => void;
}

/** Results of a retry replace the earlier ones for the same variable, in the order first sent. */
const mergeResults = (
  earlier: ReadonlyArray<SecretImportResult> | null,
  latest: ReadonlyArray<SecretImportResult>,
): Array<SecretImportResult> => {
  const merged = new Map((earlier ?? []).map((result) => [result.envName, result] as const));
  for (const result of latest) {
    merged.set(result.envName, result);
  }
  return [...merged.values()];
};

/** The left pane: the project, and the file pasted or chosen. */
const FilePane = ({
  projects,
  projectId,
  onProject,
  locked,
  done,
  text,
  onText,
  unreadable,
}: {
  readonly projects: ReadonlyArray<Project>;
  readonly projectId: number | null;
  readonly onProject: (id: number) => void;
  /** An import has been sent: the project is fixed. */
  readonly locked: boolean;
  /** Everything was saved: the text can no longer change. */
  readonly done: boolean;
  readonly text: string;
  readonly onText: (text: string) => void;
  readonly unreadable: ReadonlyArray<number>;
}): ReactElement => {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-3.5 bg-surface-2 px-[18px] py-4">
      <Field label="Into project">
        {(id) => (
          <Select
            id={id}
            disabled={locked}
            options={projects.map((option) => ({
              value: String(option.id),
              label: option.name,
            }))}
            value={projectId === null ? undefined : String(projectId)}
            onValueChange={(next) => onProject(Number(next))}
            placeholder="Pick a project"
          />
        )}
      </Field>
      <Field
        label="The file"
        aside={
          <>
            <Button
              variant="secondary"
              size="sm"
              disabled={done}
              onClick={() => picker.current?.click()}
            >
              <Icon name="file" size={13} />
              Choose file
            </Button>
            <input
              ref={picker}
              type="file"
              hidden
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => {
                const [file] = event.target.files ?? [];
                event.target.value = '';
                if (file !== undefined) {
                  inBackground(file.text().then(onText));
                }
              }}
            />
          </>
        }
      >
        {(id) => (
          <>
            <textarea
              id={id}
              value={text}
              disabled={done}
              onChange={(event) => onText(event.target.value)}
              spellCheck={false}
              autoComplete="off"
              placeholder={'# paste a .env file\nAPI_KEY=…'}
              className="min-h-[260px] w-full flex-1 resize-y rounded-control border-0 bg-bg px-3 py-2.5 font-mono text-label leading-[1.65] text-prose ring-1 ring-control-edge outline-none ring-inset placeholder:text-placeholder focus:ring-acc max-[760px]:min-h-[160px]"
            />
            <Hint>Read in your browser as you paste. Comments and blank lines are ignored.</Hint>
            {unreadable.length === 0 ? null : (
              <span className="text-small leading-[1.4] text-warn">
                {unreadable.length === 1 ? 'Line' : 'Lines'} {unreadable.join(', ')}{' '}
                {unreadable.length === 1 ? 'is' : 'are'} not NAME=value, so{' '}
                {unreadable.length === 1 ? 'it is' : 'they are'} left out.
              </span>
            )}
          </>
        )}
      </Field>
    </div>
  );
};

/** What the hub answered, with the heading that takes focus when the answer arrives. */
const ResultsBlock = ({
  results,
  where,
  headingRef,
}: {
  readonly results: ReadonlyArray<SecretImportResult>;
  readonly where: string;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
}): ReactElement => {
  const saved = results.filter((result) => result.status !== 'rejected').length;
  const rejected = results.length - saved;
  return (
    <>
      <h3 ref={headingRef} tabIndex={-1} className="m-0 text-ui font-medium text-dim outline-none">
        {plural(saved, 'secret')} saved in {where}
        {rejected === 0 ? '' : ` · ${rejected} rejected`}
      </h3>
      <ResultsTable results={results} />
      {rejected === 0 ? null : (
        <p className="m-0 text-small leading-[1.45] text-dim">
          The rejected ones stay ticked below with the text you pasted. Fix them, or untick them,
          and import again.
        </p>
      )}
    </>
  );
};

/** The preview of what the pasted text holds, or what to expect while it is empty. */
const PreviewBlock = ({
  rows,
  draft,
  onDraft,
  held,
  where,
}: {
  readonly rows: ReadonlyArray<ImportRow>;
  readonly draft: Draft;
  readonly onDraft: (draft: Draft) => void;
  readonly held: ReadonlyMap<string, SecretView>;
  readonly where: string;
}): ReactElement => {
  const count = (status: ImportStatus): number =>
    rows.filter((row) => row.status === status).length;
  const leftOut = rows.length - count('new') - count('replace');
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <h3 className="m-0 mr-auto text-ui font-medium text-dim">
          {rows.length === 0 ? 'Nothing pasted yet' : `${plural(rows.length, 'variable')} found`}
        </h3>
        {rows.length === 0 ? null : (
          <>
            <Badge tone="accent" size="sm">
              {count('new')} new
            </Badge>
            <Badge tone="warn" size="sm">
              {count('replace')} replace
            </Badge>
            <Badge tone="neutral" size="sm">
              {leftOut} left out
            </Badge>
          </>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="m-0 text-ui leading-normal text-dim">
          Each variable in the file shows here with what it becomes in {where}.
        </p>
      ) : (
        <PreviewTable rows={rows} draft={draft} onDraft={onDraft} existing={held} />
      )}
      {count('server') === 0 ? null : (
        <div className="flex items-start gap-2.5 rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
          <Icon name="info" size={15} className="mt-0.5" />
          <span>
            Server settings such as ports belong in the hub’s environment file, not here. A project
            secret only reaches that project’s sessions, so a port set here would change nothing
            about the hub.
          </span>
        </div>
      )}
      <p className="m-0 flex items-start gap-2 text-small leading-[1.45] text-warn">
        <Icon name="warn" size={14} className="mt-px" />
        Agents in {where} can read every variable you import. Dev and test values only.
      </p>
    </>
  );
};

/** The words in the footer beside the buttons: what is ticked, or why it cannot be sent. */
const footerStatus = (
  rows: ReadonlyArray<ImportRow>,
  chosen: ReadonlyArray<ImportRow>,
  unnamed: boolean,
  capProblem: string | null,
): ReactElement | string => {
  if (capProblem !== null) {
    return capProblem;
  }
  const replacing = chosen.filter((row) => row.status === 'replace').length;
  return (
    <>
      {chosen.length} of {rows.filter((row) => row.importable).length} ticked
      {replacing === 0 ? '' : ` · ${replacing} will replace values already saved`}
      {unnamed ? ' · give each new one a name' : ''}
    </>
  );
};

export const ImportDialog = ({
  projects,
  projectId: preset,
  secrets,
  onClose,
}: ImportDialogProps): ReactElement => {
  const importer = useImportSecrets();
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const [projectId, setProjectId] = useState<number | null>(preset ?? projects[0]?.id ?? null);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [results, setResults] = useState<ReadonlyArray<SecretImportResult> | null>(null);
  const where = projects.find((candidate) => candidate.id === projectId)?.name ?? 'this project';
  const held = useMemo(
    () =>
      new Map(
        secrets
          .filter((secret) => secret.kind === 'project' && secret.projectId === projectId)
          .map((secret) => [secret.envName ?? '', secret] as const),
      ),
    [secrets, projectId],
  );
  const parsed = useMemo(() => parseEnvFile(text), [text]);
  const rows = useMemo(
    () =>
      classifyImport(
        parsed.variables,
        [...held.values()].map((secret) => ({ envName: secret.envName ?? '', name: secret.name })),
      ),
    [parsed, held],
  );
  const chosen = rows.filter((row) => ticked(row, draft));
  const unnamed = chosen.some(
    (row) => row.status !== 'replace' && nameOf(row, draft).trim() === '',
  );
  const capProblem = importCapProblem(chosen.length);
  // every item answered saved: nothing is left to send, so the preview gives way to the results
  const done = results !== null && results.every((result) => result.status !== 'rejected');

  // the answer arrived: focus goes to its heading, which a screen reader reads out
  useEffect(() => {
    if (results !== null) {
      resultsHeading.current?.focus();
    }
  }, [results]);

  const onSent = (answer: ReadonlyArray<SecretImportResult>): void => {
    setResults((earlier) => mergeResults(earlier, answer));
    const rejected = new Set(
      answer.filter((result) => result.status === 'rejected').map((result) => result.envName),
    );
    if (rejected.size === 0) {
      // every value is saved: the page forgets them
      setText('');
      setDraft(emptyDraft);
      return;
    }
    // some were refused: the text stays, the saved rows are unticked and the refused ones stay
    // ticked, so they can be corrected and sent again
    setDraft((current) => ({
      names: current.names,
      plain: current.plain,
      ticks: {
        ...current.ticks,
        ...Object.fromEntries(chosen.map((row) => [row.envName, rejected.has(row.envName)])),
      },
    }));
  };

  const send = (): void => {
    if (projectId === null || importer.isPending || capProblem !== null) {
      return;
    }
    // a replace sends its kind only if the owner touched it, so an untouched one keeps what is saved
    const items: Array<ImportItem> = chosen.map((row) => {
      const touched = draft.plain[row.envName];
      return row.status === 'replace'
        ? {
            envName: row.envName,
            value: row.value,
            policy: 'replace',
            ...(touched === undefined ? {} : { plain: touched }),
          }
        : {
            envName: row.envName,
            value: row.value,
            policy: 'create',
            name: nameOf(row, draft).trim(),
            plain: touched ?? false,
          };
    });
    importer.mutate({ projectId, items }, { onSuccess: onSent });
  };

  const saved = results?.filter((result) => result.status !== 'rejected').length ?? 0;
  return (
    <Dialog
      open
      size="large"
      onOpenChange={(open) => (open ? undefined : onClose())}
      title="Import a .env file"
      description="Paste the file or choose it, then tick what to keep. Nothing is saved until you import, and the pasted text itself is never stored."
      busy={importer.isPending}
      footer={
        done ? (
          <Button onClick={onClose}>Done</Button>
        ) : (
          <>
            <span role="status" className="mr-auto text-label leading-[1.35] text-dim">
              {footerStatus(rows, chosen, unnamed, capProblem)}
            </span>
            <Button variant="ghost" disabled={importer.isPending} onClick={onClose}>
              {results === null ? 'Cancel' : 'Done'}
            </Button>
            <Button
              disabled={chosen.length === 0 || unnamed || projectId === null || capProblem !== null}
              aria-disabled={importer.isPending}
              onClick={send}
            >
              {importer.isPending ? 'Importing…' : `Import ${plural(chosen.length, 'secret')}`}
            </Button>
          </>
        )
      }
      notice={refusalAlert(importer.error)}
    >
      <p role="status" className="sr-only">
        {results === null ? '' : `${saved} saved, ${results.length - saved} rejected`}
      </p>
      <div className="grid min-h-0 flex-1 grid-cols-[380px_minmax(0,1fr)] gap-px overflow-auto border-t border-line bg-line-solid max-[760px]:grid-cols-1">
        <FilePane
          projects={projects}
          projectId={projectId}
          onProject={(id) => {
            setProjectId(id);
            setDraft(emptyDraft);
          }}
          locked={results !== null}
          done={done}
          text={text}
          onText={setText}
          unreadable={parsed.unreadable}
        />
        <div className="flex min-w-0 flex-col gap-3 bg-surface-2 px-[18px] py-4">
          {results === null ? null : (
            <ResultsBlock results={results} where={where} headingRef={resultsHeading} />
          )}
          {done ? null : (
            <PreviewBlock rows={rows} draft={draft} onDraft={setDraft} held={held} where={where} />
          )}
        </div>
      </div>
    </Dialog>
  );
};
