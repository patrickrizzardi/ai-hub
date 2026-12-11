import type { Door } from './doors';
import { globMatches } from './doors';
import type { CategoryMapping } from './manifest';
import { declaredDefinitions } from './manifest';

export const checkDefinitionDoors = (mappings: Record<string, CategoryMapping>): Array<Door> =>
  declaredDefinitions(mappings).map(({ category, patterns }) => ({
    name: `check definition: ${category}`,
    globs: patterns.map((pattern) => pattern.toLowerCase()),
    words: [],
    labels: [],
  }));

export const patternsMatchingNoFile = (
  mappings: Record<string, CategoryMapping>,
  files: ReadonlyArray<string>,
): Array<{ category: string; pattern: string }> => {
  const lowered = files.map((path) => path.toLowerCase());
  return declaredDefinitions(mappings).flatMap(({ category, patterns }) =>
    patterns
      .filter((pattern) => !lowered.some((path) => globMatches(pattern.toLowerCase(), path)))
      .map((pattern) => ({ category, pattern })),
  );
};

export const declaredSymlinks = (
  mappings: Record<string, CategoryMapping>,
  symlinks: ReadonlyArray<string>,
): Array<{ category: string; path: string }> =>
  declaredDefinitions(mappings).flatMap(({ category, patterns }) =>
    symlinks
      .filter((path) =>
        patterns.some((pattern) => globMatches(pattern.toLowerCase(), path.toLowerCase())),
      )
      .map((path) => ({ category, path })),
  );
