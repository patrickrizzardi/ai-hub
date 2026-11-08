import type { ComponentProps, ReactElement, ReactNode, Ref } from 'react';

import { Field } from '@/components/ui/Field';
import { TextInput } from '@/components/ui/TextInput';

/** A link inside the auth pages' text: cyan with a dashed-cyan underline, as the mockup draws it. */
export const linkLook = 'border-0 border-b border-acc-dash text-acc no-underline hover:text-acc-2';

interface AuthFieldProps extends Omit<ComponentProps<'input'>, 'id' | 'ref'> {
  readonly label: string;
  readonly inputRef?: Ref<HTMLInputElement>;
  /** A line under the field while it has no error, such as the password's length. */
  readonly hint?: string;
  /** The hub's message for this field; it takes the hint's place and marks the field invalid. */
  readonly error?: ReactNode;
  /** Another element that describes the field as well, such as the card's banner. */
  readonly describedBy?: string | undefined;
}

/**
 * One labelled field of the auth card. The input names its error, or else its hint, as its
 * description, then `describedBy`, so a screen reader reads the reason when the field takes focus.
 */
export const AuthField = ({
  label,
  inputRef,
  hint,
  error,
  describedBy,
  ...input
}: AuthFieldProps): ReactElement => (
  <Field label={label}>
    {(id) => {
      let note: { id: string; look: string; text: ReactNode } | null = null;
      if (error !== undefined) {
        note = { id: `${id}-error`, look: 'text-label text-crit', text: error };
      } else if (hint !== undefined) {
        note = { id: `${id}-hint`, look: 'text-small text-dim', text: hint };
      }
      return (
        <>
          <TextInput
            ref={inputRef}
            id={id}
            aria-invalid={error === undefined ? undefined : true}
            aria-describedby={
              [note?.id, describedBy].filter((one) => one !== undefined).join(' ') || undefined
            }
            {...input}
          />
          {note === null ? null : (
            <p id={note.id} className={`m-0 leading-[1.4] ${note.look}`}>
              {note.text}
            </p>
          )}
        </>
      );
    }}
  </Field>
);
