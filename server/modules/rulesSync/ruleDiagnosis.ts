import Project from '../../database/models/Project';
import Rule from '../../database/models/Rules';
import { RULE_DESCRIPTION_MAX, RULE_NAME_MAX } from '../../../shared/validation/RuleSync';
import type { RuleFileFieldsView, RuleFileProblem } from '../../../shared/validation/RuleSync';
import { checkRuleFields, readRuleFileCandidate, rewriteRuleFields } from './ruleFile';
import type { RuleFieldIssue, RuleFileFields } from './ruleFile';

/*
 * What is wrong with an unimportable rule file, as data the owner's card shows (card #519), and what
 * the file would be with the owner's corrections applied. The same judgement runs for the card, the
 * live check and the fix, so a name the check calls free is the name the fix imports.
 */

export interface FieldPatch {
  name?: string | undefined;
  description?: string | undefined;
}

export interface Diagnosis {
  // the file after the patch (the file itself when there is none); null when it cannot be read
  text: string | null;
  // null when the file cannot be read
  hasFrontmatter: boolean | null;
  fields: RuleFileFieldsView | null;
  problems: Array<RuleFileProblem>;
  // the rule the text makes; only when nothing is wrong
  ruleFields: RuleFileFields | null;
}

const unfixable = (message: string): Diagnosis => ({
  text: null,
  hasFrontmatter: null,
  fields: null,
  problems: [{ kind: 'fileUnfixable', field: 'file', message }],
  ruleFields: null,
});

export const unreadableFile = (why: string): Diagnosis =>
  unfixable(`The hub cannot read this file: ${why}.`);

const LABEL = { name: 'name', description: 'description' } as const;

// A sentence for a name or description the library refuses, from what the value is.
const fieldProblem = (
  field: 'name' | 'description',
  value: string,
  issue: RuleFieldIssue,
): RuleFileProblem => {
  const trimmed = value.trim();
  const limit = field === 'name' ? RULE_NAME_MAX : RULE_DESCRIPTION_MAX;
  if (field === 'description' && trimmed.length > limit) {
    return {
      kind: 'descriptionTooLong',
      field,
      message: `The description is ${trimmed.length} characters; the limit is ${limit}.`,
      value: trimmed,
      length: trimmed.length,
      limit,
    };
  }
  let message = `The ${LABEL[field]} is not valid: ${issue.message}.`;
  if (trimmed === '') message = `The ${LABEL[field]} is empty.`;
  else if (/[\r\n]/u.test(trimmed)) message = `The ${LABEL[field]} must be one line.`;
  else if (trimmed.length > limit) {
    message = `The ${LABEL[field]} is ${trimmed.length} characters; the limit is ${limit}.`;
  }
  return { kind: 'fieldInvalid', field, message, value: trimmed };
};

const otherProblem = (issue: RuleFieldIssue): RuleFileProblem => ({
  kind: 'fileUnfixable',
  field: 'file',
  message:
    issue.field === 'content'
      ? 'The file has no text after its frontmatter.'
      : `The file's ${issue.field} is not valid: ${issue.message}.`,
});

// An empty field patch value would read back as "no value" (the stem, the first heading), so it is
// refused where it is sent.
const blankPatchProblems = (patch: FieldPatch): Array<RuleFileProblem> =>
  (['name', 'description'] as const).flatMap((field) =>
    patch[field] !== undefined && patch[field].trim() === ''
      ? [
          {
            kind: 'fieldInvalid' as const,
            field,
            message: `The ${LABEL[field]} is empty.`,
            value: '',
          },
        ]
      : [],
  );

const clashOf = async (
  userId: number,
  name: string,
  ruleIdAtPath: number | null,
): Promise<Extract<RuleFileProblem, { kind: 'nameTaken' }> | null> => {
  const other = await Rule.findOne({ where: { userId, name } });
  if (other === null || other.id === ruleIdAtPath) return null;
  const project =
    other.projectId === null
      ? null
      : await Project.findOne({
          attributes: ['id', 'name'],
          where: { id: other.projectId, userId },
        });
  const where = project === null ? 'as a global rule' : `in ${project.name}`;
  return {
    kind: 'nameTaken',
    field: 'name',
    message: `The name ${name} already exists ${where}.`,
    value: name,
    clash: { ruleId: other.id, projectId: other.projectId, projectName: project?.name ?? null },
  };
};

/*
 * Judges the file `text` at `path` with `patch` applied, as the library would judge the rule it
 * makes. `ruleIdAtPath` is the project's rule already at this path (its own name is no clash). O(n)
 * in the file's size and at most two queries.
 */
export const diagnoseRuleFile = async ({
  userId,
  text,
  path,
  patch,
  ruleIdAtPath,
}: {
  userId: number;
  text: string;
  path: string;
  patch: FieldPatch;
  ruleIdAtPath: number | null;
}): Promise<Diagnosis> => {
  const blank = blankPatchProblems(patch);
  const fromFile = readRuleFileCandidate(text, path);
  if (!fromFile.ok) return unfixable(`The frontmatter cannot be read: ${fromFile.reason}.`);
  const hasPatch = patch.name !== undefined || patch.description !== undefined;
  const rewritten =
    hasPatch && blank.length === 0 ? rewriteRuleFields(text, patch) : { ok: true as const, text };
  if (!rewritten.ok) return unfixable(`The frontmatter cannot be read: ${rewritten.reason}.`);
  const read = readRuleFileCandidate(rewritten.text, path);
  if (!read.ok) return unfixable(`The frontmatter cannot be read: ${read.reason}.`);
  const { candidate } = read;
  const checked = checkRuleFields(candidate);
  const problems: Array<RuleFileProblem> = [...blank];
  if (!checked.ok) {
    for (const issue of checked.issues) {
      if (issue.field === 'name' || issue.field === 'description') {
        if (!problems.some((one) => one.field === issue.field)) {
          problems.push(fieldProblem(issue.field, candidate[issue.field], issue));
        }
      } else {
        problems.push(otherProblem(issue));
      }
    }
  }
  const name = candidate.name.trim();
  if (name !== '' && !problems.some((one) => one.field === 'name')) {
    const clash = await clashOf(userId, name, ruleIdAtPath);
    if (clash !== null) problems.push(clash);
  }
  return {
    text: rewritten.text,
    hasFrontmatter: candidate.hasFrontmatter,
    fields: {
      name: candidate.name,
      description: candidate.description,
      trigger: candidate.trigger,
    },
    problems,
    ruleFields: checked.ok && problems.length === 0 ? checked.fields : null,
  };
};

// Whether the card can fix the file: it is read, and no problem is beyond a name or description.
export const isFixable = (diagnosis: Diagnosis): boolean =>
  diagnosis.fields !== null && !diagnosis.problems.some((one) => one.kind === 'fileUnfixable');
