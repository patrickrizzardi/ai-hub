import { useState } from 'react';

import type {
  HubChoiceName,
  HubListName,
  HubSettingName,
  HubSettingsPatch,
  HubToggleName,
} from '@shared/validation/HubSettings';

import { useUpdateSettings } from './api/queries';
import { refusalText } from './logic/settingsText';

export type SettingKey = HubSettingName | HubListName | HubChoiceName | HubToggleName;

/** An editor that is open: the text in its field, and for a setting that has one, whether Off is picked. */
export interface Draft {
  readonly draft: string;
  readonly off: boolean;
  readonly items?: ReadonlyArray<string>;
}

export type Drafts = Partial<Record<SettingKey, Draft>>;

/** What the editor would save, as the text the setting's value is compared with. */
const proposed = ({ draft, off, items }: Draft): string => {
  if (items !== undefined) {
    return items.map((item) => item.trim()).join(',');
  }
  return off ? '0' : draft.trim();
};

/** Whether an open editor holds something other than the value in force. */
export const isUnsaved = (draft: Draft, current: string): boolean => proposed(draft) !== current;

export interface SettingDrafts {
  readonly drafts: Drafts;
  readonly set: (name: SettingKey, draft: Draft | null) => void;
}

/**
 * The editors that are open, for the whole page: a row opens one with Edit, and the header counts
 * the ones that hold a change. Nothing here reaches the hub; a row saves through its own editor.
 */
export const useSettingDrafts = (): SettingDrafts => {
  const [drafts, setDrafts] = useState<Drafts>({});
  const set = (name: SettingKey, draft: Draft | null): void => {
    setDrafts((previous) => {
      const others = Object.entries(previous).filter(([key]) => key !== name);
      return Object.fromEntries(draft === null ? others : [...others, [name, draft]]);
    });
  };
  return { drafts, set };
};

export interface SettingEditor {
  /** The open editor, or undefined while the row only reads. */
  readonly draft: Draft | undefined;
  readonly open: (draft: Draft) => void;
  /** Typing clears a refusal, since it was about what was typed before. */
  readonly change: (draft: Draft) => void;
  /** Closes the editor and drops what was typed. */
  readonly cancel: () => void;
  /** Sends a PATCH naming only this setting; the editor closes once the hub has taken it. */
  readonly save: (value: number | string | boolean | ReadonlyArray<number>) => void;
  /** Sends null for this setting at once: the stored value goes and the fallback applies. */
  readonly useDefault: () => void;
  /** The hub's reason when it refused the last request for this setting, else undefined. */
  readonly refusal: string | undefined;
  readonly busy: boolean;
}

/**
 * One setting's editing: its open editor (held by the page) and its saves. Each row owns one, so a
 * refusal shows at its own field and keeps what was typed. A save sends only this setting's name;
 * the hub's answer replaces the cached settings (api/queries.ts), so the row shows the new value
 * and source with no refetch, and the editor closes.
 */
export const useSettingEditor = (name: SettingKey, shared: SettingDrafts): SettingEditor => {
  const update = useUpdateSettings();

  const send = (
    value: number | string | boolean | ReadonlyArray<number> | null,
    onDone: () => void,
  ): void => {
    // the one key is this setting's name, which the union of names makes too wide for the patch type
    const patch = { [name]: value } as HubSettingsPatch;
    update.mutate(patch, { onSuccess: onDone });
  };

  return {
    draft: shared.drafts[name],
    open: (draft) => {
      update.reset();
      shared.set(name, draft);
    },
    change: (draft) => {
      if (update.isError) {
        update.reset();
      }
      shared.set(name, draft);
    },
    cancel: () => {
      update.reset();
      shared.set(name, null);
    },
    save: (value) => {
      send(value, () => {
        shared.set(name, null);
      });
    },
    useDefault: () => {
      send(null, () => undefined);
    },
    refusal: update.isError ? refusalText(update.error) : undefined,
    busy: update.isPending,
  };
};
