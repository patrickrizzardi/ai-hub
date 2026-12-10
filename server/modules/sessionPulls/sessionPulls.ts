import type {
  SessionPullRow,
  SessionPulls,
  SessionPullsProject,
} from '../../../shared/validation/SessionPulls';
import { listOpenPulls } from '../pullList/githubPulls';
import { failureOf, pullRowsOf } from '../pullList/pullList';
import { sessionsInTreeAndHandOffChain } from '../sessions/sessions';
import { gitTokenOf, repoProjectOf } from '../worktrees/project';
import { pullsOpenedBy } from './store';
import type { RecordedPull } from './store';

interface ProjectReading {
  project: SessionPullsProject;
  pulls: Array<SessionPullRow>;
}

const readProject = async (
  userId: number,
  projectId: number,
  recorded: ReadonlyArray<RecordedPull>,
): Promise<ProjectReading> => {
  const project = await repoProjectOf(userId, projectId);
  const base = { projectId, name: project.name };
  try {
    if (project.github === null) {
      return {
        project: { ...base, slug: null, state: 'noGithub', error: null, truncated: false },
        pulls: [],
      };
    }
    const { slug } = project.github;
    const { pulls: open, truncated } = await listOpenPulls(await gitTokenOf(userId), slug);
    const openedBy = new Map(recorded.map((pull) => [pull.prNumber, pull]));
    const mine = open.filter((pull) => openedBy.has(pull.number));
    const rows = await pullRowsOf(userId, projectId, slug, mine);
    return {
      project: { ...base, slug, state: 'ok', error: null, truncated },
      pulls: rows.flatMap((row) => {
        const opener = openedBy.get(row.number);
        return opener === undefined
          ? []
          : [
              {
                ...row,
                projectId,
                projectName: project.name,
                openedBySessionId: opener.openedBySessionId,
                openedByAgent: opener.openedByAgent,
              },
            ];
      }),
    };
  } catch (error) {
    return {
      project: {
        ...base,
        slug: project.github?.slug ?? null,
        state: 'failed',
        error: failureOf(error),
        truncated: false,
      },
      pulls: [],
    };
  }
};

export const sessionPulls = async (userId: number, sessionId: string): Promise<SessionPulls> => {
  const recorded = await pullsOpenedBy(
    userId,
    await sessionsInTreeAndHandOffChain(userId, sessionId),
  );
  const byProject = Map.groupBy(recorded, (pull) => pull.projectId);
  const readings = await Promise.all(
    [...byProject].map(async ([projectId, pulls]) => readProject(userId, projectId, pulls)),
  );
  return {
    pulls: readings
      .flatMap((reading) => reading.pulls)
      .toSorted((first, second) => second.updatedAt.localeCompare(first.updatedAt)),
    projects: readings.map((reading) => reading.project),
  };
};
