import type { AutoMergeReadiness } from '../../../shared/validation/AutoMergeReadiness';
import { GithubError } from '../github/client';
import { findProject } from '../projects/projects';
import { DoorVerdictError } from '../doorVerdict/errors';
import { readBranchTip, readFeatureMap, readManifest } from '../doorVerdict/gather';
import { readBaseFiles } from '../doorVerdict/baseFiles';
import { readinessOf } from '../doorVerdict/readiness';
import {
  FEATURE_MAP_CATEGORY,
  VERIFICATION_CATEGORIES,
} from '../doorVerdict/verificationCategories';
import { WorktreeError } from '../worktrees/errors';
import { repoInfo } from '../worktrees/github';
import { gitTokenOf, repoProjectFrom } from '../worktrees/project';
import type { ManifestFacts } from '../doorVerdict/decide';

const groupOf = new Map(
  VERIFICATION_CATEGORIES.map((category) => [category.id, category] as const),
);

const manifestView = (manifest: ManifestFacts): AutoMergeReadiness['manifest'] => {
  if (manifest.kind === 'ok') {
    return { state: 'found', problem: null, namedKinds: Object.keys(manifest.mappings).length };
  }
  return {
    state: manifest.kind,
    problem: manifest.kind === 'missing' ? null : manifest.problem,
    namedKinds: 0,
  };
};

const emptyView = (projectId: number): AutoMergeReadiness => ({
  projectId,
  state: 'noGithub',
  problems: [],
  baseRef: null,
  baseSha: null,
  readAt: new Date().toISOString(),
  manifest: { state: 'missing', problem: null, namedKinds: 0 },
  featureMap: { needed: false, state: 'ok' },
  missing: [],
  kinds: [],
});

const judgedState = (
  unreadable: ReadonlyArray<string>,
  missing: ReadonlyArray<string>,
): AutoMergeReadiness['state'] => {
  if (unreadable.length > 0) return 'cantJudge';
  return missing.length > 0 ? 'notReady' : 'ready';
};

const failureOf = (error: unknown): string => {
  if (
    error instanceof GithubError ||
    error instanceof WorktreeError ||
    error instanceof DoorVerdictError
  ) {
    return error.message;
  }
  throw error;
};

export const projectReadiness = async (
  userId: number,
  projectId: number,
): Promise<AutoMergeReadiness> => {
  const project = repoProjectFrom(await findProject(userId, projectId));
  if (project.github === null) return emptyView(project.id);
  const { slug } = project.github;
  try {
    const token = await gitTokenOf(userId);
    const { defaultBranch } = await repoInfo(token, slug);
    const baseSha = await readBranchTip(token, slug, defaultBranch);
    const [manifest, map, baseFiles] = await Promise.all([
      readManifest(userId, project.id, baseSha),
      readFeatureMap(userId, project.id, baseSha),
      readBaseFiles(userId, project.id, baseSha),
    ]);
    const { missing, unreadable, kinds } = readinessOf({ manifest, map, baseFiles });
    const needsMap =
      manifest.kind === 'ok' && manifest.mappings[FEATURE_MAP_CATEGORY]?.kind === 'check';
    const state = judgedState(unreadable, missing);
    return {
      projectId: project.id,
      state,
      problems: unreadable,
      baseRef: defaultBranch,
      baseSha,
      readAt: new Date().toISOString(),
      manifest: manifestView(manifest),
      featureMap: { needed: needsMap, state: map.kind === 'ok' ? 'ok' : map.kind },
      missing,
      kinds: kinds.map((kind) => {
        const category = groupOf.get(kind.id);
        const shared = {
          id: kind.id,
          group: category?.group ?? 'core',
          catches: category?.catches ?? '',
        };
        if (kind.state === 'covered') {
          return { ...shared, state: kind.state, check: kind.check, defines: kind.defines };
        }
        if (kind.state === 'na' || kind.state === 'waived') {
          return { ...shared, state: kind.state, reason: kind.reason };
        }
        return { ...shared, state: kind.state, problem: kind.problem };
      }),
    };
  } catch (error) {
    return { ...emptyView(project.id), state: 'cantJudge', problems: [failureOf(error)] };
  }
};
