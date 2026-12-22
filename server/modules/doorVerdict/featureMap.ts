import * as v from 'valibot';
import { globMatches } from './doors';

/*
 * The feature map of a repository: `feature-map.json` at its root, read at the base branch tip. It
 * is either the list of entries or `{ "entries": [...] }`. An entry is
 * `{ id, title, routes, paths }`: `paths` are globs of source files (Bun.Glob syntax, case-sensitive,
 * relative to the repository root), `routes` are app route patterns whose `:param` segments match
 * any one segment. An entry is touched when a changed file matches one of its paths; it is driven
 * when a drive visited a route matching one of its routes.
 */

export const FEATURE_MAP_PATH = 'feature-map.json';

const EntrySchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  title: v.string(),
  routes: v.array(v.pipe(v.string(), v.startsWith('/'))),
  paths: v.array(v.pipe(v.string(), v.minLength(1))),
  own: v.optional(v.array(v.pipe(v.string(), v.minLength(1)))),
});

const MapSchema = v.pipe(
  v.union([
    v.pipe(
      v.array(EntrySchema),
      v.transform((entries) => ({ entries })),
    ),
    v.object({ entries: v.array(EntrySchema) }),
  ]),
  v.check(
    ({ entries }) => new Set(entries.map((entry) => entry.id)).size === entries.length,
    'Entry ids must be unique',
  ),
);

export type FeatureEntry = v.InferOutput<typeof EntrySchema>;

export type ParsedFeatureMap =
  { ok: true; entries: Array<FeatureEntry> } | { ok: false; problem: string };

const jsonOf = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

export const parseFeatureMap = (text: string): ParsedFeatureMap => {
  const json = jsonOf(text);
  if (!json.ok) return { ok: false, problem: `${FEATURE_MAP_PATH} is not valid JSON` };
  const parsed = v.safeParse(MapSchema, json.value);
  if (!parsed.success) {
    const [issue] = parsed.issues;
    const where = (issue.path ?? []).map((step) => String(step.key)).join('.');
    return {
      ok: false,
      problem: `${FEATURE_MAP_PATH} is not a feature map: ${issue.message}${where === '' ? '' : ` at ${where}`}`,
    };
  }
  return { ok: true, entries: parsed.output.entries };
};

// A route without its query string, its hash and a trailing slash ('/' stays '/').
export const normalRoute = (route: string): string => {
  const path = route.split(/[?#]/u)[0] ?? '';
  const trimmed = path.replace(/\/+$/u, '');
  return trimmed === '' ? '/' : trimmed;
};

export const routeMatches = (pattern: string, visited: string): boolean => {
  const want = normalRoute(pattern).split('/');
  const have = normalRoute(visited).split('/');
  return (
    want.length === have.length &&
    want.every(
      (part, at) =>
        part === have[at] || (part.startsWith(':') && part.length > 1 && (have[at] ?? '') !== ''),
    )
  );
};

export const entryTouchedBy = (entry: FeatureEntry, path: string): boolean =>
  entry.paths.some((pattern) => globMatches(pattern, path));

export const entryOwns = (entry: FeatureEntry, path: string): boolean =>
  (entry.own ?? entry.paths).some((pattern) => globMatches(pattern, path));

export const entryDrivenBy = (entry: FeatureEntry, visitedRoutes: ReadonlyArray<string>): boolean =>
  entry.routes.some((pattern) => visitedRoutes.some((visited) => routeMatches(pattern, visited)));
