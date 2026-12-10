import * as v from 'valibot';
import { VERIFICATION_CATEGORIES } from './verificationCategories';

/*
 * A repository's verification manifest: `verification.json` at its root, read at a pull request's
 * head commit. `{ "categories": { "<category id>": { "check": "<CI check name>" } | { "na": "<reason>" } } }`.
 * The category ids are the data of verificationCategories.ts; the hub names no tool. A mapping
 * names the check exactly as GitHub reports it (a matrix job's `test (ubuntu)`, a reusable
 * workflow's `ci / lint`). A pull request that changes this file is a one-way door (doors.ts).
 */

export const VERIFICATION_MANIFEST_PATH = 'verification.json';

export type CategoryMapping = { kind: 'check'; check: string } | { kind: 'na'; reason: string };

const NonBlank = v.pipe(v.string(), v.trim(), v.minLength(1));

const MappingSchema = v.union([
  v.pipe(
    v.strictObject({ check: NonBlank }),
    v.transform(({ check }): CategoryMapping => ({ kind: 'check', check })),
  ),
  v.pipe(
    v.strictObject({ na: NonBlank }),
    v.transform(({ na }): CategoryMapping => ({ kind: 'na', reason: na })),
  ),
]);

const ManifestSchema = v.strictObject({ categories: v.record(v.string(), MappingSchema) });

export type ParsedManifest =
  { ok: true; mappings: Record<string, CategoryMapping> } | { ok: false; problem: string };

const jsonOf = (text: string): { value: unknown } | null => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
};

export const parseManifest = (text: string): ParsedManifest => {
  const json = jsonOf(text);
  if (json === null) {
    return { ok: false, problem: `${VERIFICATION_MANIFEST_PATH} is not valid JSON` };
  }
  const parsed = v.safeParse(ManifestSchema, json.value);
  if (!parsed.success) {
    const [issue] = parsed.issues;
    const where = issue.path?.map((step) => String(step.key)).join('.') ?? '';
    return {
      ok: false,
      problem: `${VERIFICATION_MANIFEST_PATH} is invalid${where === '' ? '' : ` at ${where}`}: each category is { "check": "<CI check name>" } or { "na": "<reason>" }, both non-blank`,
    };
  }
  const known = new Set(VERIFICATION_CATEGORIES.map((category) => category.id));
  const unknown = Object.keys(parsed.output.categories).filter((id) => !known.has(id));
  if (unknown.length > 0) {
    return {
      ok: false,
      problem: `${VERIFICATION_MANIFEST_PATH} names unknown categories: ${unknown.join(', ')}; the categories are ${[...known].join(', ')}`,
    };
  }
  return { ok: true, mappings: parsed.output.categories };
};

// The categories the manifest does not map or mark n/a, in the list's order.
export const unmappedCategories = (mappings: Record<string, CategoryMapping>): Array<string> =>
  VERIFICATION_CATEGORIES.filter((category) => mappings[category.id] === undefined).map(
    (category) => category.id,
  );

// The distinct check names the manifest maps.
export const mappedChecks = (mappings: Record<string, CategoryMapping>): Array<string> => [
  ...new Set(
    Object.values(mappings).flatMap((mapping) => (mapping.kind === 'check' ? [mapping.check] : [])),
  ),
];
