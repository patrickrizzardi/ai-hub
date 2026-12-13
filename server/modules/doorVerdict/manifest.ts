import * as v from 'valibot';
import { VERIFICATION_CATEGORIES } from './verificationCategories';

export const VERIFICATION_MANIFEST_PATH = 'verification.json';

export type CategoryMapping =
  | { kind: 'check'; check: string; defines: Array<string> }
  | { kind: 'na'; reason: string }
  | { kind: 'waived'; reason: string };

const NonBlank = v.pipe(v.string(), v.trim(), v.minLength(1));

const DECLARED_PATH_PROBLEM =
  'a repository-root-relative path or glob: no leading "/", no ".." segment, no backslash';

export const normalDeclaredPath = (declared: string): string => {
  const withoutDot = declared.replace(/^(\.\/)+/u, '');
  return withoutDot.endsWith('/') ? `${withoutDot}**` : withoutDot;
};

const isRootRelative = (declared: string): boolean =>
  !declared.startsWith('/') && !declared.includes('\\') && !declared.split('/').includes('..');

const DeclaredPath = v.pipe(
  NonBlank,
  v.check(isRootRelative, DECLARED_PATH_PROBLEM),
  v.transform(normalDeclaredPath),
);

const MappingSchema = v.union([
  v.pipe(
    v.strictObject({ check: NonBlank, defines: v.optional(v.array(DeclaredPath)) }),
    v.transform(({ check, defines }): CategoryMapping => ({
      kind: 'check',
      check,
      defines: [...new Set(defines ?? [])],
    })),
  ),
  v.pipe(
    v.strictObject({ na: NonBlank }),
    v.transform(({ na }): CategoryMapping => ({ kind: 'na', reason: na })),
  ),
  v.pipe(
    v.strictObject({ waived: NonBlank }),
    v.transform(({ waived }): CategoryMapping => ({ kind: 'waived', reason: waived })),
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

const badWaivedKind = (manifest: unknown): string | null => {
  if (typeof manifest !== 'object' || manifest === null || !('categories' in manifest)) return null;
  const { categories } = manifest;
  if (typeof categories !== 'object' || categories === null) return null;
  for (const [kind, mapping] of Object.entries(categories)) {
    if (typeof mapping !== 'object' || mapping === null || !('waived' in mapping)) continue;
    const reasonIsText = typeof mapping.waived === 'string' && mapping.waived.trim() !== '';
    if (!reasonIsText || Object.keys(mapping).length !== 1) return kind;
  }
  return null;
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
    const badWaiver = badWaivedKind(json.value);
    if (badWaiver !== null) {
      return {
        ok: false,
        problem: `${VERIFICATION_MANIFEST_PATH} is invalid at categories.${badWaiver}: the "waived" value of kind ${badWaiver} must be a non-empty string giving the reason, and the kind may hold nothing else`,
      };
    }
    return {
      ok: false,
      problem: `${VERIFICATION_MANIFEST_PATH} is invalid${where === '' ? '' : ` at ${where}`}: each category is { "check": "<CI check name>", "defines": ["<path or glob>", ...] } or { "na": "<reason>" } or { "waived": "<reason>" }; defines entries are ${DECLARED_PATH_PROBLEM}`,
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

export const waivedKinds = (
  mappings: Record<string, CategoryMapping>,
): Array<{ id: string; reason: string }> =>
  VERIFICATION_CATEGORIES.flatMap((category) => {
    const mapping = mappings[category.id];
    return mapping?.kind === 'waived' ? [{ id: category.id, reason: mapping.reason }] : [];
  });

export const unmappedCategories = (mappings: Record<string, CategoryMapping>): Array<string> =>
  VERIFICATION_CATEGORIES.filter((category) => mappings[category.id] === undefined).map(
    (category) => category.id,
  );

export const mappedChecks = (mappings: Record<string, CategoryMapping>): Array<string> => [
  ...new Set(
    Object.values(mappings).flatMap((mapping) => (mapping.kind === 'check' ? [mapping.check] : [])),
  ),
];

export const categoriesWithoutDefinitions = (
  mappings: Record<string, CategoryMapping>,
): Array<string> =>
  VERIFICATION_CATEGORIES.filter((category) => {
    const mapping = mappings[category.id];
    return mapping?.kind === 'check' && mapping.defines.length === 0;
  }).map((category) => category.id);

export interface CheckDefinitions {
  category: string;
  patterns: Array<string>;
}

export const declaredDefinitions = (
  mappings: Record<string, CategoryMapping>,
): Array<CheckDefinitions> =>
  VERIFICATION_CATEGORIES.flatMap((category) => {
    const mapping = mappings[category.id];
    return mapping?.kind === 'check' && mapping.defines.length > 0
      ? [{ category: category.id, patterns: mapping.defines }]
      : [];
  });
