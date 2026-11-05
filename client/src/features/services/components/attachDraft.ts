import { useEffect, useRef, useState } from 'react';

import type {
  AttachInput,
  AttachmentScope,
  AttachPreview,
} from '@shared/validation/ServiceAttachment';
import type { ServiceSettingsView } from '@shared/validation/Services';

import type { ApiError } from '../../library/api/http';
import { useAttachPreview } from '../api/attachments';
import type { EnvNames } from '../logic/suggest';
import { namesOf, namesTaken, namesUnder, prefixesFor, sameNames } from '../logic/suggest';

/*
 * The attach dialog's draft and the preview the hub answers for it. A refused name keeps the last
 * preview of the same service on screen, so the fields the owner fixes it in stay; a draft whose
 * default variable names the project already has gets names under the service's prefix, then the
 * service's and the version's (logic/suggest.ts), until the owner types a name of their own.
 */

export interface Draft {
  readonly service: string;
  readonly version: string | null;
  /** Null until the owner edits them: the hub's default (a slug of the project name) stands. */
  readonly databases: ReadonlyArray<string> | null;
  readonly scope: AttachmentScope;
  readonly env: EnvNames;
}

export const inputOf = (draft: Draft): AttachInput => ({
  service: draft.service,
  ...(draft.version === null ? {} : { version: draft.version }),
  ...(draft.databases === null ? {} : { databases: [...draft.databases] }),
  scope: draft.scope,
  env: draft.env,
});

const fresh = (service: ServiceSettingsView | undefined): Draft | null =>
  service === undefined
    ? null
    : { service: service.service, version: null, databases: null, scope: 'project', env: {} };

/** Names the dialog filled in because the defaults were taken, and the prefix they carry. */
export interface Suggested {
  readonly service: string;
  readonly prefix: string;
  readonly level: number;
  readonly defaults: EnvNames;
  readonly env: EnvNames;
}

export interface AttachDraft {
  readonly current: Draft | null;
  /** The preview to show: the answer for this draft, else the last one for the same service. */
  readonly shown: AttachPreview | undefined;
  readonly checking: boolean;
  /** The preview's own failure, with the field it names when it names one. */
  readonly previewError: ApiError | null;
  readonly suggested: Suggested | null;
  /**
   * The preview refuses the names only because the project has them, and the dialog is about to
   * fill names under a prefix: those refusals are about to be gone, so they are not shown.
   */
  readonly suggesting: boolean;
  readonly update: (change: Partial<Draft>) => void;
}

interface NextSuggestion {
  readonly level: number;
  readonly prefix: string;
  readonly defaults: EnvNames;
}

/**
 * The names the dialog will fill next, or null: the preview says only that the names are taken, the
 * names are still the hub's or the dialog's own (one the owner typed is theirs), and a prefix is left
 * to try. A suggestion for another service starts over.
 */
const nextSuggestion = (
  current: Draft | null,
  preview: AttachPreview | undefined,
  settled: boolean,
  suggested: Suggested | null,
): NextSuggestion | null => {
  if (current === null || preview === undefined || !settled || !namesTaken(preview)) {
    return null;
  }
  const held = suggested?.service === current.service ? suggested : null;
  const untouched =
    held === null ? Object.keys(current.env).length === 0 : sameNames(current.env, held.env);
  const level = (held?.level ?? 0) + 1;
  const prefix = prefixesFor(preview.service, preview.version)[level - 1];
  if (!untouched || prefix === undefined || preview.service !== current.service) {
    return null;
  }
  return { level, prefix, defaults: held?.defaults ?? namesOf(preview) };
};

/** Fills names under the next prefix while the preview says only that the names are taken. */
const useSuggestion = (
  current: Draft | null,
  preview: AttachPreview | undefined,
  settled: boolean,
  setDraft: (draft: Draft) => void,
): { readonly suggested: Suggested | null; readonly suggesting: boolean } => {
  const [suggested, setSuggested] = useState<Suggested | null>(null);
  const next = nextSuggestion(current, preview, settled, suggested);
  useEffect(() => {
    if (next === null || current === null) {
      return;
    }
    const env = namesUnder(next.defaults, next.prefix);
    setSuggested({ service: current.service, ...next, env });
    setDraft({ ...current, env });
  }, [next, current, setDraft]);
  const stillOurs =
    suggested !== null &&
    current !== null &&
    suggested.service === current.service &&
    sameNames(current.env, suggested.env);
  return { suggested: stillOurs ? suggested : null, suggesting: next !== null };
};

export const useAttachDraft = (
  projectId: number,
  enabled: ReadonlyArray<ServiceSettingsView>,
  onChange: () => void,
): AttachDraft => {
  const [draft, setDraft] = useState<Draft | null>(null);
  const current = draft ?? fresh(enabled[0]);
  const preview = useAttachPreview(projectId, current === null ? null : inputOf(current));
  const last = useRef<AttachPreview | undefined>(undefined);
  if (preview.data !== undefined) {
    last.current = preview.data;
  }
  const kept = last.current?.service === current?.service ? last.current : undefined;
  const shown = preview.data ?? kept;
  const { suggested, suggesting } = useSuggestion(
    current,
    preview.data,
    !preview.isFetching,
    setDraft,
  );
  return {
    current,
    shown,
    checking: preview.isFetching,
    previewError: preview.isError ? preview.error : null,
    suggested,
    suggesting,
    update: (change) => {
      if (current !== null) {
        onChange();
        setDraft({ ...current, ...change });
      }
    },
  };
};
