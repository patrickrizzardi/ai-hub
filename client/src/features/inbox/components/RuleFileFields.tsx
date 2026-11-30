import type {
  RuleFileFieldsView,
  RuleFileProblem,
  UnimportableRuleCard,
} from '@shared/validation/RuleSync';
import type { ReactElement } from 'react';

import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';

import type { RuleFormValues } from '../logic/ruleCard';
import { problemsOn, triggerLabel } from '../logic/ruleCard';

const countLine = 'flex flex-wrap gap-x-2 gap-y-0.5 text-label leading-normal';

/** A line under a field that says the value is refused: a cross, so colour is not the only signal. */
const Refusal = ({ text }: { readonly text: string }): ReactElement => (
  <span className={`${countLine} text-crit`}>
    <span aria-hidden="true">✕</span> {text}
  </span>
);

/**
 * The name's line: the hub's check of the typed name, or nothing while it is the file's own. The
 * wrapper is always in the page and is a polite status region, so a screen reader hears the check's
 * answer (a region that appears with its text is often not announced).
 */
const NameLine = ({
  id,
  edited,
  checking,
  problems,
  projectName,
}: {
  readonly id: string;
  readonly edited: boolean;
  readonly checking: boolean;
  readonly problems: ReadonlyArray<RuleFileProblem>;
  readonly projectName: string;
}): ReactElement => {
  const [first] = problems;
  const line = (): ReactElement | null => {
    if (!edited) {
      return null;
    }
    if (first !== undefined) {
      return <Refusal text={first.message} />;
    }
    if (checking) {
      return <span className={`${countLine} text-dim`}>Checking the name…</span>;
    }
    return (
      <span className={`${countLine} text-ok`}>
        <Icon name="check" size={13} className="mt-0.5" /> No rule in {projectName} has this name
      </span>
    );
  };
  // an empty region leaves the grid flow, so it adds no row gap
  return (
    <div id={id} role="status" className="empty:absolute">
      {line()}
    </div>
  );
};

/** The description's line: how long it is against the limit, and how far over, with the original length. */
const DescriptionLine = ({
  id,
  length,
  limit,
  wasLength,
  edited,
  problems,
}: {
  readonly id: string;
  readonly length: number;
  readonly limit: number;
  readonly wasLength: number;
  readonly edited: boolean;
  readonly problems: ReadonlyArray<RuleFileProblem>;
}): ReactElement => {
  const over = length - limit;
  // the length is the typed text's; any other refusal is the hub's word for it (empty, two lines)
  const other = problems.find((problem) => problem.kind !== 'descriptionTooLong');
  return (
    <div id={id} className={countLine}>
      {over > 0 ? (
        <>
          <span className="font-mono text-crit">
            ✕ {length} / {limit}
          </span>
          <span className="text-crit">
            {over} {over === 1 ? 'character' : 'characters'} over
          </span>
        </>
      ) : (
        <span className="font-mono text-dim">
          {length} / {limit}
        </span>
      )}
      {other === undefined ? null : <span className="text-crit">✕ {other.message}</span>}
      {edited && wasLength > limit ? (
        <span className="ml-auto text-dim">was {wasLength}</span>
      ) : null}
    </div>
  );
};

/**
 * "Fix it here": the file's name and description as editable fields, and its trigger read-only (the
 * body and the trigger are never edited on the card). The field at fault has a red edge; the name is
 * checked by the hub as it is typed; the description's count is the typed text's. A description is
 * never cut for the owner.
 */
export const RuleFileFields = ({
  card,
  fields,
  values,
  onChange,
  held,
  checking,
  problems,
  edited,
}: {
  readonly card: UnimportableRuleCard;
  readonly fields: RuleFileFieldsView;
  readonly values: RuleFormValues;
  readonly onChange: (next: RuleFormValues) => void;
  /** The fix is on its way: the fields are held as they are. */
  readonly held: boolean;
  /** The hub has not answered for the typed text yet. */
  readonly checking: boolean;
  /** What is wrong with the file with the typed text applied. */
  readonly problems: ReadonlyArray<RuleFileProblem>;
  readonly edited: { readonly name: boolean; readonly description: boolean };
}): ReactElement => {
  const nameProblems = problemsOn(problems, 'name');
  const descriptionProblems = problemsOn(problems, 'description');
  const descriptionLength = values.description.trim().length;
  const { descriptionMax } = card.limits;
  // a box for a long text when the description came over the limit, a shorter one otherwise
  const startsOver = card.problems.some((problem) => problem.kind === 'descriptionTooLong');
  const descriptionBad = descriptionLength > descriptionMax || descriptionProblems.length > 0;
  return (
    <div className="grid max-w-[720px] gap-3.5">
      <Field label="Name">
        {(id) => (
          <>
            <TextInput
              id={id}
              value={values.name}
              readOnly={held}
              aria-invalid={nameProblems.length > 0}
              aria-describedby={`${id}-line`}
              onChange={(event) => onChange({ ...values, name: event.target.value })}
            />
            <NameLine
              id={`${id}-line`}
              edited={edited.name}
              checking={checking}
              problems={nameProblems}
              projectName={card.projectName}
            />
          </>
        )}
      </Field>
      <Field label="Description">
        {(id) => (
          <>
            <TextArea
              id={id}
              prose
              // a refused description keeps a red edge, as a refused one-line field does
              className="aria-invalid:ring-crit!"
              minHeight={startsOver ? 96 : 56}
              rows={4}
              value={values.description}
              readOnly={held}
              aria-invalid={descriptionBad}
              aria-describedby={`${id}-line`}
              onChange={(event) => onChange({ ...values, description: event.target.value })}
            />
            <DescriptionLine
              id={`${id}-line`}
              length={descriptionLength}
              limit={descriptionMax}
              wasLength={fields.description.trim().length}
              edited={edited.description}
              problems={descriptionProblems}
            />
          </>
        )}
      </Field>
      <Field label="Trigger">
        {() => (
          <div className="rounded-control bg-transparent px-3 py-[9px] text-ui leading-normal text-dim ring-1 ring-line ring-inset">
            {triggerLabel(fields.trigger.by)}
            {fields.trigger.by === 'GLOB' ? (
              <>
                {' · '}
                <span className="font-mono">{fields.trigger.globs.join(', ')}</span>
              </>
            ) : null}
            {' · from the file, unchanged'}
          </div>
        )}
      </Field>
    </div>
  );
};
