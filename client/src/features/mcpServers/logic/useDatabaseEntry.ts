import type { RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { McpServerView } from '@shared/validation/McpServer';

import { useDeleteFlow } from '../../secrets/components/dialogParts';
import {
  useCreateMcpServer,
  useDeleteMcpServer,
  useMcpServers,
  useUpdateMcpServer,
} from '../api/queries';
import type { DatabaseDraft, DatabaseField, DatabaseProblems } from './databaseDraft';
import {
  createDatabaseBodyOf,
  databaseFieldOrder,
  databaseProblems,
  deleteWarningOf,
  patchDatabaseBodyOf,
  withoutProblemsOf,
} from './databaseDraft';
import type { DatabaseRefusal } from './databaseRefusal';
import { databaseRefusalOf } from './databaseRefusal';

export const firstFocusableOf = (
  root: HTMLElement | null,
  field: DatabaseField,
): HTMLElement | null =>
  root?.querySelector<HTMLElement>(
    `[data-field="${field}"] input, [data-field="${field}"] textarea, [data-field="${field}"] button`,
  ) ?? null;

interface CheckedProblems {
  readonly kind: DatabaseDraft['kind'];
  readonly problems: DatabaseProblems;
}

export interface DatabaseEntry {
  readonly body: RefObject<HTMLDivElement | null>;
  readonly refusal: DatabaseRefusal;
  readonly problems: DatabaseProblems;
  readonly saving: boolean;
  readonly removing: boolean;
  readonly savable: boolean;
  readonly removeError: string | null;
  readonly deletion: ReturnType<typeof useDeleteFlow>;
  readonly change: (patch: Partial<DatabaseDraft>) => void;
  readonly save: () => void;
}

export const useDatabaseEntry = ({
  server,
  draft,
  onDraftChange,
  onClose,
}: {
  readonly server: McpServerView | null;
  readonly draft: DatabaseDraft;
  readonly onDraftChange: (change: Partial<DatabaseDraft>) => void;
  readonly onClose: () => void;
}): DatabaseEntry => {
  const adding = server === null;
  const servers = useMcpServers();
  const create = useCreateMcpServer();
  const update = useUpdateMcpServer();
  const remove = useDeleteMcpServer();
  const [checked, setChecked] = useState<CheckedProblems>({ kind: draft.kind, problems: {} });
  const [focusRequest, setFocusRequest] = useState<{ readonly field: DatabaseField } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusRequest !== null) {
      firstFocusableOf(body.current, focusRequest.field)?.focus();
    }
  }, [focusRequest]);

  const refusal = databaseRefusalOf(adding ? create.error : update.error, draft.route);
  const clientProblems = checked.kind === draft.kind ? checked.problems : {};
  const saving = create.isPending || update.isPending;
  const patchBody = adding ? null : patchDatabaseBodyOf(server, draft);
  const otherNames = (servers.data ?? [])
    .filter((row) => row.id !== server?.id)
    .map((row) => row.name);

  const save = (): void => {
    if (saving || remove.isPending) {
      return;
    }
    const found = databaseProblems(draft, otherNames);
    setChecked({ kind: draft.kind, problems: found });
    const first = databaseFieldOrder.find((field) => found[field] !== undefined);
    if (first !== undefined) {
      setFocusRequest({ field: first });
    } else if (adding) {
      create.mutate(createDatabaseBodyOf(draft), { onSuccess: onClose });
    } else if (patchBody !== null) {
      update.mutate({ id: server.id, body: patchBody }, { onSuccess: onClose });
    }
  };

  const deletion = useDeleteFlow({
    thing: server?.name ?? 'this database',
    pending: remove.isPending,
    locked: saving,
    error: remove.error,
    confirmLabel: 'Delete for good',
    warning: deleteWarningOf(
      server?.name ?? '',
      server?.agentIds.length ?? 0,
      server?.database?.hasPassword === true,
    ),
    onDelete: () => {
      if (server !== null) {
        remove.mutate(server.id, { onSuccess: onClose });
      }
    },
  });

  return {
    body,
    refusal,
    problems: { ...refusal.problems, ...clientProblems },
    saving,
    removing: remove.isPending,
    savable: adding || patchBody !== null,
    removeError: remove.error?.message ?? null,
    deletion,
    change: (patch) => {
      onDraftChange(patch);
      setChecked((held) => ({ ...held, problems: withoutProblemsOf(held.problems, patch) }));
      create.reset();
      update.reset();
    },
    save,
  };
};
