import type { Transaction } from 'sequelize';
import AgentModel from '../../database/models/Agent';
import Project from '../../database/models/Project';
import type ScheduledJob from '../../database/models/ScheduledJob';
import ScheduledRun from '../../database/models/ScheduledRun';

/*
 * A run keeps its own copy of the names its job, agent and project had, so a run whose job has
 * been deleted (jobId null) still reads properly in History and the Inbox. The copy is taken when
 * the run is made, and again when the job is deleted, so it holds the names the job last had.
 * The agent and project of a job are the owner's (composite keys), so the lookups filter on the
 * job's userId.
 */

export interface RunNames {
  jobName: string;
  agentName: string;
  projectName: string | null;
}

export const namesOfJob = async (
  job: ScheduledJob,
  transaction?: Transaction,
): Promise<RunNames> => {
  const agent = await AgentModel.findOne({
    attributes: ['name'],
    where: { id: job.agentId, userId: job.userId },
    ...(transaction === undefined ? {} : { transaction }),
  });
  const project =
    job.projectId === null
      ? null
      : await Project.findOne({
          attributes: ['name'],
          where: { id: job.projectId, userId: job.userId },
          ...(transaction === undefined ? {} : { transaction }),
        });
  return {
    jobName: job.name,
    agentName: agent?.name ?? '',
    projectName: project?.name ?? null,
  };
};

// Writes the job's current names onto all of its runs (called as the job is deleted).
export const refreshRunNames = async (
  job: ScheduledJob,
  transaction: Transaction,
): Promise<void> => {
  await ScheduledRun.update(await namesOfJob(job, transaction), {
    where: { jobId: job.id, userId: job.userId },
    transaction,
  });
};
