import { QueryTypes } from 'sequelize';
import type { Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Agent from '../../database/models/Agent';
import Project from '../../database/models/Project';
import ProjectToolchain from '../../database/models/ProjectToolchain';
import ToolchainSetting from '../../database/models/ToolchainSetting';
import ToolchainVersion from '../../database/models/ToolchainVersion';
import { ToolchainRequestChangeFieldsSchema } from '../../../shared/validation/LibraryChange';
import type { ToolchainRequestChangeFields } from '../../../shared/validation/LibraryChange';
import { LibraryError } from '../library/errors';
import { ToolchainsError } from './errors';
import { addProjectPickIn, publishProjectPicks } from './settings';
import { toolchains } from './toolchains';
import { findOwned } from '../findOwned';

/*
 * What the library change pipeline (library/changeKinds.ts, kind toolchain) needs of an agent's
 * request for a toolchain: how the request is read and checked, why an approval is refused, and what
 * approving does. The request is only ever a create (migration 135's
 * libraryChanges_toolchain_create_only): nothing exists until the owner approves, which adds the
 * version to the project's picks (settings.ts addProjectPickIn, the write the project's Toolchains
 * tab makes) in the approval's own transaction, so the pick and the request's status never disagree.
 * The request names the agent that asks (the proposer: the hub sets it from the run), the project
 * (the asking session's own, never one the agent names) and one toolchain version.
 *
 * "Available" is what the owner's Settings › Toolchains offers a project: a toolchain of the
 * catalog that is switched on, at a version on its allowed list. A request for anything else is
 * refused when it is made, naming what is available, and an approval is refused again, leaving the
 * request pending, when it has stopped being so.
 */

interface Refusal {
  kind: 'notFound' | 'conflict';
  message: string;
}

interface AvailableRow {
  toolchain: string;
  version: string;
}

// "Node.js: 22.1.0, 20.0.0; Rust: 1.98.1" over the toolchains that are on and have an allowed
// version, in the catalog's order, versions in the order the owner added them; "none" when there are
// none. O(toolchains + allowed versions): one query.
export const availableText = async (transaction?: Transaction): Promise<string> => {
  const rows = await sequelize.query<AvailableRow>(
    `SELECT v."toolchain", v."version"
       FROM "toolchainVersions" v JOIN "toolchainSettings" s ON s."toolchain" = v."toolchain"
      WHERE s."enabled" ORDER BY v."addedAt", v."version"`,
    { type: QueryTypes.SELECT, ...(transaction === undefined ? {} : { transaction }) },
  );
  const parts = toolchains()
    .registry.list()
    .flatMap(({ name, label }) => {
      const versions = rows.filter((row) => row.toolchain === name).map(({ version }) => version);
      return versions.length === 0
        ? []
        : [`${label} (toolchain "${name}"): ${versions.join(', ')}`];
    });
  return parts.length === 0
    ? 'none: the owner has switched no toolchain on with an allowed version in Settings › Toolchains'
    : parts.join('; ');
};

/*
 * Why the request cannot be made, or approved, for the project now, or null. In order: the
 * project is not the user's (gone), the toolchain is not in the catalog, it is switched off, the
 * version is not on its allowed list, the project has it attached already. Each message names what
 * is wrong and, for a toolchain or version that is not available, what is.
 */
export const unavailableReason = async (
  userId: number,
  pick: { projectId: number; toolchain: string; version: string },
  transaction?: Transaction,
): Promise<Refusal | null> => {
  const withTransaction = transaction === undefined ? {} : { transaction };
  const project = await Project.findOne({
    where: { id: pick.projectId, userId },
    ...withTransaction,
  });
  if (project === null) {
    return { kind: 'notFound', message: 'The project the request is for no longer exists.' };
  }
  const definition = toolchains().registry.find(pick.toolchain);
  if (definition === null) {
    return {
      kind: 'notFound',
      message: `Unknown toolchain "${pick.toolchain}". Available: ${await availableText(transaction)}.`,
    };
  }
  const setting = await ToolchainSetting.findOne({
    where: { toolchain: definition.name },
    ...withTransaction,
  });
  if (setting?.enabled !== true) {
    return {
      kind: 'conflict',
      message: `${definition.label} is switched off in Settings › Toolchains, so it cannot be attached. Available: ${await availableText(transaction)}.`,
    };
  }
  const allowed = await ToolchainVersion.findOne({
    where: { toolchain: definition.name, version: pick.version },
    ...withTransaction,
  });
  if (allowed === null) {
    return {
      kind: 'notFound',
      message: `Unknown ${definition.label} version "${pick.version}". Available: ${await availableText(transaction)}.`,
    };
  }
  const attached = await ProjectToolchain.findOne({
    where: { projectId: pick.projectId, toolchain: definition.name, version: pick.version },
    ...withTransaction,
  });
  if (attached !== null) {
    return {
      kind: 'conflict',
      message: `${definition.label} ${pick.version} is attached to project ${project.name} already.`,
    };
  }
  return null;
};

const requestLabel = (label: string, version: string, projectName: string): string =>
  `${label} ${version} for project ${projectName}`;

export const toolchainRequestSpec = {
  /*
   * The whole request from what the tool gave (the asking agent's id, the session's project and the
   * toolchain version asked for): refused with a LibraryError naming what is wrong when the
   * toolchain or version is not available or is attached already.
   */
  merge: async (
    given: Record<string, unknown>,
    userId: number,
    transaction: Transaction,
  ): Promise<ToolchainRequestChangeFields> => {
    const id = v.pipe(v.number(), v.integer(), v.minValue(1));
    const agentId = v.parse(id, given['agentId']);
    const projectId = v.parse(id, given['projectId']);
    const toolchain = v.parse(v.string(), given['toolchain']);
    const version = v.parse(v.string(), given['version']);
    const agent = await findOwned(
      Agent,
      { id: agentId, userId, transaction },
      () => new LibraryError('Your agent no longer exists', 'notFound'),
    );
    const refusal = await unavailableReason(userId, { projectId, toolchain, version }, transaction);
    if (refusal !== null) throw new LibraryError(refusal.message, refusal.kind);
    const project = await Project.findOne({ where: { id: projectId, userId }, transaction });
    const definition = toolchains().registry.get(toolchain);
    if (project === null) throw new LibraryError('Your project no longer exists', 'notFound');
    return {
      name: requestLabel(definition.label, version, project.name),
      agentId,
      agentName: agent.name,
      projectId,
      projectName: project.name,
      toolchain: definition.name,
      toolchainLabel: definition.label,
      version,
    };
  },

  validate: (operation: string, input: unknown): ToolchainRequestChangeFields => {
    if (operation !== 'create') {
      throw new LibraryError(
        'A toolchain request is only ever asked for, never changed.',
        'conflict',
      );
    }
    return v.parse(ToolchainRequestChangeFieldsSchema, input);
  },

  // Why approving the request is refused now, or null; the request stays pending when it is.
  refusal: async (userId: number, fields: ToolchainRequestChangeFields): Promise<string | null> =>
    (await unavailableReason(userId, fields))?.message ?? null,

  /*
   * Approves: re-checks inside the approval's transaction, then adds the version to the project's
   * picks, keeping the ones it has, and answers the project's id (the request's targetId). A pick the
   * toolchain's settings refuse (a switch-off or a removal that raced the approval) throws, so the
   * request stays pending.
   */
  apply: async (
    userId: number,
    fields: ToolchainRequestChangeFields,
    transaction: Transaction,
  ): Promise<number> => {
    const refusal = await unavailableReason(userId, fields, transaction);
    if (refusal !== null) throw new LibraryError(refusal.message, 'conflict');
    try {
      await addProjectPickIn(
        fields.projectId,
        { toolchain: fields.toolchain, version: fields.version },
        transaction,
      );
    } catch (error) {
      if (error instanceof ToolchainsError) throw new LibraryError(error.message, 'conflict');
      throw error;
    }
    return fields.projectId;
  },

  // After the commit: the project's picks and the toolchain rows to the user's open clients.
  push: async (userId: number, projectId: number): Promise<void> =>
    publishProjectPicks(userId, projectId),
};
