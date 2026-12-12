import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { TextInput } from '@/components/ui/TextInput';
import { describeFailure } from '@/lib/failure';
import { DEFAULT_VERIFY_FAIL_LIMIT } from '@shared/validation/Project';

import { useSaveVerifyFailLimit } from '../library/api/queries';
import type { Project } from '../library/api/types';

const textOf = (limit: number | null | undefined): string =>
  String(limit === undefined ? DEFAULT_VERIFY_FAIL_LIMIT : (limit ?? ''));

const limitOf = (text: string): number | null | 'invalid' => {
  const trimmed = text.trim();
  if (trimmed === '') {
    return null;
  }
  return /^[1-9]\d{0,3}$/.test(trimmed) ? Number(trimmed) : 'invalid';
};

export const VerifyFailLimit = ({ project }: { readonly project: Project }): ReactElement => {
  const save = useSaveVerifyFailLimit();
  const stored = textOf(project.verifyFailLimit);
  const [text, setText] = useState(stored);
  const limit = limitOf(text);
  return (
    <form
      className="grid gap-2 rounded-control bg-panel px-3.5 py-3 ring-1 ring-line ring-inset"
      onSubmit={(event) => {
        event.preventDefault();
        if (limit !== 'invalid') {
          save.mutate({ projectId: project.id, limit });
        }
      }}
    >
      <Field label="Verification rounds before the card goes to its lead">
        {(controlId) => (
          <TextInput
            id={controlId}
            inputMode="numeric"
            value={text}
            aria-invalid={limit === 'invalid'}
            placeholder="No limit"
            onChange={(event) => {
              save.reset();
              setText(event.target.value);
            }}
          />
        )}
      </Field>
      <p className="m-0 text-small leading-[1.45] text-dim">
        After this many failed rounds a card of {project.name} is no longer sent back to its worker:
        its lead fixes it, accepts it or escalates it. Leave it blank for no limit, so the lead
        decides each time.
      </p>
      <div className="flex items-center gap-3">
        <Button
          type="submit"
          size="sm"
          disabled={limit === 'invalid' || save.isPending || text === stored}
        >
          Save
        </Button>
        {limit === 'invalid' ? (
          <span role="alert" className="text-small text-crit">
            A whole number from 1, or blank for no limit.
          </span>
        ) : null}
        {save.isError ? (
          <span role="alert" className="text-small text-crit">
            Not saved: {describeFailure(save.error).message}
          </span>
        ) : null}
      </div>
    </form>
  );
};
