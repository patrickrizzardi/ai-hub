import type { ReactElement } from 'react';
import { useId } from 'react';

import type { HubListName, HubListSetting } from '@shared/validation/HubSettings';

import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/TextInput';

import { parseSize, reminderExample, sizeLabel } from '../logic/reminders';
import { allowedListRange, listTexts } from '../logic/settingsText';
import type { Draft, SettingEditor } from '../useSettingEditor';
import { isUnsaved } from '../useSettingEditor';
import { EditorStrip } from './EditorStrip';

const mono = 'font-mono';

const sizesOf = (items: ReadonlyArray<string>): Array<number> | null => {
  const sizes = items.map(parseSize);
  return sizes.every((size) => size !== null) ? sizes : null;
};

export const ListEditor = ({
  name,
  setting,
  everyTokens,
  draft,
  editor,
}: {
  readonly name: HubListName;
  readonly setting: HubListSetting;
  readonly everyTokens: number;
  readonly draft: Draft;
  readonly editor: SettingEditor;
}): ReactElement => {
  const text = listTexts[name];
  const hintId = useId();
  const errorId = useId();
  const items = draft.items ?? [];
  const sizes = sizesOf(items);
  const refused = editor.refusal !== undefined;
  const current = setting.value.join(',');
  const unsaved = isUnsaved(draft, current) && !refused;
  const save = (): void => {
    if (sizes !== null && !editor.busy) {
      editor.save(sizes);
    }
  };
  const setItems = (next: ReadonlyArray<string>): void => {
    editor.change({ ...draft, items: next });
  };
  const preview =
    sizes === null
      ? 'type each size as a whole number, like 300000 or 300k'
      : reminderExample(
          [...sizes].sort((first, second) => first - second),
          everyTokens,
        );
  return (
    <EditorStrip
      canSave={sizes !== null}
      busy={editor.busy}
      onSave={save}
      onCancel={editor.cancel}
      field={
        <div className="flex flex-col gap-2">
          {items.length === 0 ? (
            <div className="text-label leading-normal text-dim">
              No sizes: reminders are off. Add a size to turn them on.
            </div>
          ) : null}
          {items.map((item, position) => (
            <div key={position} className="flex items-center gap-2.5">
              <div className="w-[140px] flex-none sm:w-[140px]">
                <TextInput
                  aria-label={`${text.fieldLabel} ${position + 1}`}
                  aria-describedby={refused ? `${errorId} ${hintId}` : hintId}
                  aria-invalid={refused || parseSize(item) === null}
                  inputMode="text"
                  value={item}
                  readOnly={editor.busy}
                  aria-disabled={editor.busy}
                  className={`${mono} py-2! leading-[1.4]! ring-acc! aria-invalid:ring-crit! max-sm:h-11 max-sm:py-0! max-sm:text-[16px]!`}
                  onChange={(event) => {
                    setItems(
                      items.map((existing, at) =>
                        at === position ? event.target.value : existing,
                      ),
                    );
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      save();
                    }
                  }}
                />
              </div>
              <span className="text-label text-dim">{text.unit}</span>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${text.fieldLabel.toLowerCase()} ${position + 1}`}
                aria-disabled={editor.busy}
                onClick={() => {
                  if (!editor.busy) {
                    setItems(items.filter((_, at) => at !== position));
                  }
                }}
              >
                Remove
              </Button>
            </div>
          ))}
          <div>
            <Button
              size="sm"
              variant="secondary"
              aria-disabled={editor.busy}
              onClick={() => {
                if (!editor.busy) {
                  setItems([...items, '']);
                }
              }}
            >
              Add size
            </Button>
          </div>
          {refused ? (
            <div id={errorId} role="alert" className="text-label leading-[1.4] text-crit">
              {editor.refusal}
            </div>
          ) : null}
        </div>
      }
      hint={
        <div id={hintId} className="flex flex-col gap-0.5 text-label leading-[1.4]">
          <span className="text-small text-dim">
            {allowedListRange(name)} · type 300000, 300,000 or 300k
          </span>
          {unsaved ? (
            <span className="text-prose">
              <span className={mono}>{setting.value.map(sizeLabel).join(', ') || 'Off'}</span> →{' '}
              <span className={`${mono} font-medium text-fg`}>
                {sizes === null ? '…' : sizes.map(sizeLabel).join(', ') || 'Off'}
              </span>{' '}
              · stored here once saved
            </span>
          ) : (
            <span className="text-prose">
              Still in force:{' '}
              <span className={mono}>{setting.value.map(sizeLabel).join(', ') || 'Off'}</span>
            </span>
          )}
          <span className="text-small text-dim">With this: {preview}</span>
        </div>
      }
    />
  );
};
