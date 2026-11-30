import type { BackupPatch, BackupView } from '@shared/validation/Backup';

/** What the form does with a key the hub holds: leave it, type a replacement, or clear it. */
export type KeyChoice = 'keep' | 'replace' | 'remove';

export interface KeyDraft {
  readonly choice: KeyChoice;
  /** The replacement typed in the password field. Held only until a save; never read back from the hub. */
  readonly text: string;
}

export interface BackupDraft {
  readonly endpointUrl: string;
  readonly region: string;
  readonly bucket: string;
  readonly keyPrefix: string;
  readonly runTime: string;
  readonly retentionDays: string;
  readonly accessKeyId: KeyDraft;
  readonly secretAccessKey: KeyDraft;
}

export const emptyKeyDraft: KeyDraft = { choice: 'keep', text: '' };

/** The form's starting text: what the hub holds, with both keys left empty (the hub never returns them). */
export const draftOf = (view: BackupView): BackupDraft => ({
  endpointUrl: view.endpointUrl ?? '',
  region: view.region ?? '',
  bucket: view.bucket ?? '',
  keyPrefix: view.keyPrefix,
  runTime: view.runTime,
  retentionDays: String(view.retentionDays),
  accessKeyId: emptyKeyDraft,
  secretAccessKey: emptyKeyDraft,
});

const nullableFields = ['endpointUrl', 'region', 'bucket'] as const;
const WHOLE_NUMBER = /^\d+$/;

export interface PatchOutcome {
  /** What a save would send: only the fields that differ from the hub's. Null when nothing differs. */
  readonly patch: BackupPatch | null;
  /** A field the form can see is not a whole number of days, so no request is made for it. */
  readonly retentionError: string | null;
}

/**
 * What saving the draft sends. The hub trims and checks every field and is the authority; this only
 * decides what differs. A cleared optional text sends null; a key is sent only when its text was
 * typed under Replace (or the key is not set yet), and null when the choice is Remove.
 */
export const patchOf = (view: BackupView, draft: BackupDraft): PatchOutcome => {
  const patch: Record<string, string | number | null> = {};
  for (const field of nullableFields) {
    const text = draft[field].trim();
    const held = view[field] ?? '';
    if (text !== held) {
      patch[field] = text === '' ? null : text;
    }
  }
  if (draft.keyPrefix.trim() !== view.keyPrefix) {
    patch['keyPrefix'] = draft.keyPrefix.trim();
  }
  if (draft.runTime.trim() !== view.runTime) {
    patch['runTime'] = draft.runTime.trim();
  }
  let retentionError: string | null = null;
  const days = draft.retentionDays.trim();
  if (days !== String(view.retentionDays)) {
    if (WHOLE_NUMBER.test(days)) {
      patch['retentionDays'] = Number(days);
    } else {
      retentionError = 'Must be a whole number of days';
    }
  }
  const keys = [
    ['accessKeyId', view.accessKeyIdSet],
    ['secretAccessKey', view.secretAccessKeySet],
  ] as const;
  for (const [name, isSet] of keys) {
    const { choice, text } = draft[name];
    const typed = text.trim();
    if (choice === 'remove' && isSet) {
      patch[name] = null;
    } else if ((choice === 'replace' || !isSet) && typed !== '') {
      patch[name] = typed;
    }
  }
  return {
    patch: Object.keys(patch).length === 0 ? null : patch,
    retentionError,
  };
};
