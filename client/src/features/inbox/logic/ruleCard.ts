import type {
  RuleFileFieldsView,
  RuleFileProblem,
  UnimportableFieldsInput,
} from '@shared/validation/RuleSync';

/** What the owner has typed into the card's two fields. */
export interface RuleFormValues {
  readonly name: string;
  readonly description: string;
}

/**
 * The fields the owner changed, each as the whole new value the hub takes (the hub trims and judges
 * the trimmed text, so a change of spacing alone is none). A field left as the file has it is left
 * out, which is what the hub reads as "leave it alone".
 */
export const editsOf = (
  fields: RuleFileFieldsView,
  values: RuleFormValues,
): UnimportableFieldsInput => {
  const name = values.name.trim();
  const description = values.description.trim();
  return {
    ...(name === fields.name ? {} : { name }),
    ...(description === fields.description ? {} : { description }),
  };
};

/** Whether `edits` changes anything. */
export const isEdited = (edits: UnimportableFieldsInput): boolean =>
  edits.name !== undefined || edits.description !== undefined;

/** The problems on one field, out of a list of the file's problems. */
export const problemsOn = (
  problems: ReadonlyArray<RuleFileProblem>,
  field: 'name' | 'description',
): Array<RuleFileProblem> => problems.filter((problem) => problem.field === field);

/** The trigger as the card shows it, read-only: "Always", "Paths", "Relevance". */
export const triggerLabel = (by: 'ALWAYS' | 'GLOB' | 'RELEVANCE'): string => {
  if (by === 'GLOB') {
    return 'Paths';
  }
  return by === 'ALWAYS' ? 'Always' : 'Relevance';
};
