import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { ChipInput } from '@/components/ui/ChipInput';
import { EditorFrame } from '@/components/ui/EditorFrame';
import { ItemId } from '@/components/ui/ItemId';
import { Field } from '@/components/ui/Field';
import { InlineNotice } from '@/components/ui/InlineNotice';
import type { SaveStatus } from '@/components/ui/SaveState';
import { SaveState } from '@/components/ui/SaveState';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { formatTokens } from '@/lib/tokens';

import type { ItemKind, Project, Rule, Runbook } from '../api/types';
import { useDeleteItem, useProjects, useSaveItem } from '../api/queries';
import { DeleteDialog } from '../components/DeleteDialog';
import { setMember } from '../logic/agentDraft';
import { JoinPreview } from '../roles/JoinPreview';
import { RolePicker } from '../roles/RolePicker';
import { useRoleOptions } from '../roles/useRoleOptions';
import type { ItemDraft, Trigger } from './itemDraft';
import { draftFromItem, isItemDirty, itemBody, newItemDraft, withTrigger } from './itemDraft';

// The contract's own wording for a RELEVANCE rule's description (shared/validation/Rule.ts).
const situationalTip =
  'Describe the situations where this rule applies, not what it says. Start with "Applies when" and name the concrete things someone would be asking for. Good: Applies when writing any code that handles logins, passwords, sessions, user input, uploads, secrets or database access. Weak: Security first programming.';

const triggerNotes: Record<Trigger['by'], string> = {
  ALWAYS: 'Loaded in full on every turn.',
  GLOB: '',
  RELEVANCE: 'Loaded when it looks relevant to the message.',
};

const saveStatus = (dirty: boolean, saving: boolean, failed: boolean): SaveStatus => {
  if (saving) {
    return 'saving';
  }
  if (failed) {
    return 'error';
  }
  return dirty ? 'unsaved' : 'saved';
};

const Pattern = ({ children }: { readonly children: string }): ReactElement => (
  <code className="font-mono text-acc-2">{children}</code>
);

/** How a GLOB rule's patterns are read, beside the field that takes them. */
const globHelp = (
  <div className="grid gap-1.5">
    <p className="m-0">
      One pattern per chip: type it, press Enter. The rule loads the first time the agent reads,
      edits or writes a file matching any one of them.
    </p>
    <p className="m-0">
      Paths are relative to the project folder. <Pattern>*</Pattern> is anything within one folder,{' '}
      <Pattern>**</Pattern> any number of folders, <Pattern>?</Pattern> one character,{' '}
      <Pattern>[abc]</Pattern> one of a set, <Pattern>{'{a,b}'}</Pattern> either one.
    </p>
    <p className="m-0">
      <Pattern>*.ts</Pattern> matches only at the project root; <Pattern>**/*.ts</Pattern> matches
      at any depth.
    </p>
    <p className="m-0">
      Not comma-separated: <Pattern>*.ts, *.tsx</Pattern> in one chip matches nothing. Use two
      chips, or <Pattern>{'**/*.{ts,tsx}'}</Pattern>.
    </p>
  </div>
);

const TriggerField = ({
  draft,
  onDraftChange,
}: {
  readonly draft: ItemDraft;
  readonly onDraftChange: (draft: ItemDraft) => void;
}): ReactElement | null => {
  const [globs, setGlobs] = useState<ReadonlyArray<string>>(
    draft.trigger?.by === 'GLOB' ? draft.trigger.globs : [],
  );
  if (draft.trigger === null) {
    return null;
  }
  const { trigger } = draft;
  return (
    <Field label="Trigger">
      {() => (
        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedControl<Trigger['by']>
            aria-label="Trigger"
            value={trigger.by}
            onValueChange={(by) => onDraftChange(withTrigger(draft, by, globs))}
            segments={[
              { value: 'ALWAYS', label: 'Always' },
              {
                value: 'GLOB',
                label: 'Glob',
                tip: 'Loads when the agent reads, edits or writes a matching file with Read, Edit or Write (not through Bash).',
              },
              {
                value: 'RELEVANCE',
                label: 'Relevance',
                tip: 'A model reads the name and description beside each message and sends the rule when it applies. It can miss: a rule that must never be missed is an Always rule.',
              },
            ]}
          />
          {trigger.by === 'GLOB' ? (
            <>
              <ChipInput
                aria-label="Glob patterns"
                values={trigger.globs}
                onValuesChange={(next) => {
                  setGlobs(next);
                  onDraftChange(withTrigger(draft, 'GLOB', next));
                }}
                placeholder="Add a pattern, Enter to keep it"
              />
              <Tooltip content={globHelp}>
                <span
                  tabIndex={0}
                  aria-label="How glob patterns work"
                  className="grid size-6 flex-none cursor-help place-items-center rounded-round text-label font-semibold text-dim ring-1 ring-line-solid ring-inset hover:text-fg"
                >
                  ?
                </span>
              </Tooltip>
            </>
          ) : (
            <span className="text-label text-dim">{triggerNotes[trigger.by]}</span>
          )}
        </div>
      )}
    </Field>
  );
};

/** The foot shows only with something to save or a failed save: the note and the two buttons. */
const editorFoot = (
  dirty: boolean,
  save: ReturnType<typeof useSaveItem>,
  onDiscard: () => void,
  onSave: () => void,
): { footNote?: ReactNode; footActions?: ReactNode } => {
  if (!dirty && !save.isError) {
    return {};
  }
  const issues = save.error?.issues ?? [];
  const failure =
    issues.length > 0
      ? issues.map((issue) => `${issue.path}: ${issue.message}`).join(' · ')
      : (save.error?.message ?? '');
  return {
    footNote: save.isError ? (
      <span role="alert" className="text-crit">
        {failure}
      </span>
    ) : (
      'Unsaved changes'
    ),
    footActions: (
      <>
        <Button variant="secondary" disabled={save.isPending} onClick={onDiscard}>
          Discard
        </Button>
        <Button disabled={save.isPending || !dirty} onClick={onSave}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
      </>
    ),
  };
};

/** Who loses the item: "3 agents get this rule and will lose it." */
const usedBy = (kind: ItemKind, count: number): string => {
  if (count === 0) {
    return `No agent gets this ${kind} right now.`;
  }
  return count === 1
    ? `1 agent gets this ${kind} and will lose it.`
    : `${count} agents get this ${kind} and will lose it.`;
};

/** The id beside the head's title; a new item has none yet. */
const headerId = (item: Rule | Runbook | null, noun: string): ReactNode =>
  item === null ? null : <ItemId id={item.id} kind={noun} />;

/** Delete in the head, and the confirm it opens: it says how many agents lose the item. */
const DeleteItem = ({
  kind,
  item,
  onDeleted,
}: {
  readonly kind: ItemKind;
  readonly item: Rule | Runbook;
  readonly onDeleted: () => void;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const remove = useDeleteItem(kind, onDeleted);
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
        Delete
      </Button>
      <DeleteDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          remove.reset();
        }}
        title={`Delete the ${item.name} ${kind}?`}
        description={`${usedBy(kind, item.agentCount)} This cannot be undone.`}
        pending={remove.isPending}
        error={remove.isError ? remove.error.message : null}
        onConfirm={() => remove.mutate(item.id)}
      />
    </>
  );
};

/** The content box's label with its token count and the toggle that folds the other fields away. */
const ContentHeader = ({
  kind,
  tokens,
  expanded,
  onExpandedChange,
}: {
  readonly kind: ItemKind;
  readonly tokens: number | null;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
}): ReactElement => (
  <div className="flex items-center gap-2.5 text-label leading-none font-medium text-dim">
    <label htmlFor={`${kind}-content`}>{kind === 'rule' ? 'Content' : 'Steps'}</label>
    <span className="font-mono text-meta font-normal">{formatTokens(tokens)} tokens</span>
    <Button
      variant="ghost"
      size="sm"
      className="ml-auto"
      aria-expanded={expanded}
      onClick={() => onExpandedChange(!expanded)}
    >
      {expanded ? 'Collapse' : 'Expand'}
    </Button>
  </div>
);

/** The Select's value for a global item; a project's is its id. */
const globalValue = 'global';

/**
 * Which project the item belongs to: None for a global item, which reaches agents through a role
 * or by hand, or one of the owner's projects, whose every session it reaches.
 */
const ProjectField = ({
  noun,
  projectId,
  projects,
  onProjectChange,
}: {
  readonly noun: string;
  readonly projectId: number | null;
  readonly projects: ReadonlyArray<Project>;
  readonly onProjectChange: (projectId: number | null) => void;
}): ReactElement => {
  const name = projects.find((project) => project.id === projectId)?.name;
  return (
    <Field
      label="Project"
      labelTip={`None makes a global ${noun}: agents get it through a role or by hand. A project ${noun} reaches every session in that project, whichever agent runs it, and no other session.`}
      aside={
        <span className="text-meta font-normal">
          {projectId === null
            ? 'global: agents get it by role or by hand'
            : `every session in ${name ?? 'the project'} gets it`}
        </span>
      }
    >
      {(id) => (
        <Select
          id={id}
          value={projectId === null ? globalValue : String(projectId)}
          onValueChange={(value) => onProjectChange(value === globalValue ? null : Number(value))}
          options={[
            { value: globalValue, label: 'None (global)' },
            ...projects.map((project) => ({ value: String(project.id), label: project.name })),
          ]}
        />
      )}
    </Field>
  );
};

/**
 * The item's roles for a global item: the picker, and the preview a role added shows before it
 * joins. A project item takes no roles, so in their place it says why, and that a global item moved
 * into a project loses its roles when saved.
 */
const RolesField = ({
  kind,
  item,
  draft,
  projectName = 'its project',
  onDraftChange,
}: {
  readonly kind: ItemKind;
  readonly item: Rule | Runbook | null;
  readonly draft: ItemDraft;
  readonly projectName: string | undefined;
  readonly onDraftChange: (draft: ItemDraft) => void;
}): ReactElement => {
  const [pendingRole, setPendingRole] = useState<number | null>(null);
  const { roles, usage } = useRoleOptions();
  const roleName = roles.find((role) => role.id === pendingRole)?.name ?? '';
  const noun = kind === 'rule' ? 'rule' : 'runbook';
  if (draft.projectId !== null) {
    return (
      <InlineNotice boxed>
        No roles: a project {noun} reaches every session in {projectName} by itself, whichever agent
        runs it.
        {draft.roleIds.length > 0 && item?.projectId === null
          ? ' Saving it there takes its roles off.'
          : ''}
      </InlineNotice>
    );
  }
  return (
    <Field
      label="Roles"
      labelTip={`Every agent with one of these roles gets this ${noun} automatically. Adding a role here changes those agents’ prompts once saved.`}
      aside={
        <span className="text-meta font-normal">
          agents with any of these roles get this {noun}
        </span>
      }
    >
      {(id) => (
        <div className="grid gap-2">
          <RolePicker
            id={id}
            aria-label="Roles"
            roles={roles}
            usage={usage}
            selectedIds={draft.roleIds}
            onPick={setPendingRole}
            onRemove={(roleId) =>
              onDraftChange({ ...draft, roleIds: setMember(draft.roleIds, roleId, false) })
            }
          />
          {pendingRole === null ? null : (
            <JoinPreview
              roleId={pendingRole}
              roleName={roleName}
              kind={kind}
              itemId={item?.id ?? null}
              onCancel={() => setPendingRole(null)}
              onConfirm={() => {
                onDraftChange({ ...draft, roleIds: setMember(draft.roleIds, pendingRole, true) });
                setPendingRole(null);
              }}
            />
          )}
        </div>
      )}
    </Field>
  );
};

interface ItemEditorProps {
  readonly kind: ItemKind;
  /** The saved item, or null for a new one. */
  readonly item: Rule | Runbook | null;
  /** The project a new item starts in (the Projects page's New); null or left out starts it global. */
  readonly presetProjectId?: number | null;
  readonly draft: ItemDraft | null;
  readonly onDraftChange: (draft: ItemDraft | null) => void;
  /** A new item was saved: the page selects it. */
  readonly onCreated: (id: number) => void;
  /** The saved item was deleted: the page selects nothing and drops its draft. */
  readonly onDeleted: () => void;
}

/** A rule or runbook in its own editor: one screen, no tabs. Nothing saves until Save. */
export const ItemEditor = ({
  kind,
  item,
  presetProjectId = null,
  draft: stored,
  onDraftChange,
  onCreated,
  onDeleted,
}: ItemEditorProps): ReactElement => {
  const [expanded, setExpanded] = useState(false);
  const { roles } = useRoleOptions();
  const projects = useProjects().data ?? [];
  const save = useSaveItem(kind);
  const saved = item === null ? newItemDraft(kind, presetProjectId) : draftFromItem(item);
  const draft = stored ?? saved;
  const dirty = isItemDirty(draft, saved);
  const change = (next: ItemDraft): void => onDraftChange(isItemDirty(next, saved) ? next : null);
  const onSave = (): void =>
    save.mutate(
      { id: item?.id ?? null, body: itemBody(draft, new Set(roles.map((role) => role.id))) },
      {
        onSuccess: (row) => {
          onDraftChange(null);
          if (item === null) {
            onCreated(row.id);
          }
        },
      },
    );
  const relevance = draft.trigger?.by === 'RELEVANCE';
  const noun = kind === 'rule' ? 'rule' : 'runbook';
  const projectName = projects.find((project) => project.id === draft.projectId)?.name;

  return (
    <EditorFrame
      title={item === null ? `New ${noun}` : draft.name || item.name}
      titleId={headerId(item, noun)}
      subtitle={draft.description || `No description yet`}
      status={
        <SaveState
          status={
            item === null && !dirty ? 'unsaved' : saveStatus(dirty, save.isPending, save.isError)
          }
        />
      }
      {...(item === null
        ? {}
        : { actions: <DeleteItem kind={kind} item={item} onDeleted={onDeleted} /> })}
      {...editorFoot(dirty, save, () => onDraftChange(null), onSave)}
    >
      {expanded ? null : (
        <>
          <Field label="Name">
            {(id) => (
              <TextInput
                id={id}
                value={draft.name}
                onChange={(event) => change({ ...draft, name: event.target.value })}
              />
            )}
          </Field>
          <ProjectField
            noun={noun}
            projectId={draft.projectId}
            projects={projects}
            onProjectChange={(projectId) => change({ ...draft, projectId })}
          />
          <RolesField
            kind={kind}
            item={item}
            draft={draft}
            projectName={projectName}
            onDraftChange={change}
          />
          <Field
            label={relevance ? 'Situational guidance' : 'Description'}
            {...(relevance ? { labelTip: situationalTip } : {})}
            aside={
              <span className="text-meta font-normal">
                {kind === 'rule'
                  ? 'shown to agents before the rule loads'
                  : 'the header agents see up front'}
              </span>
            }
          >
            {(id) => (
              <TextArea
                id={id}
                prose
                minHeight={64}
                maxHeight={200}
                value={draft.description}
                onChange={(event) => change({ ...draft, description: event.target.value })}
              />
            )}
          </Field>
          <TriggerField draft={draft} onDraftChange={change} />
        </>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-[7px]">
        <ContentHeader
          kind={kind}
          tokens={item?.contentTokens ?? null}
          expanded={expanded}
          onExpandedChange={setExpanded}
        />
        <TextArea
          id={`${kind}-content`}
          fill
          value={draft.content}
          onChange={(event) => change({ ...draft, content: event.target.value })}
        />
      </div>
    </EditorFrame>
  );
};
