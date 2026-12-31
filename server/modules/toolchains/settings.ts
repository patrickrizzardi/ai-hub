import { QueryTypes } from 'sequelize';
import type { Order, Transaction } from 'sequelize';
import * as v from 'valibot';
import { sequelize } from '../../database/models';
import Project from '../../database/models/Project';
import ProjectToolchain from '../../database/models/ProjectToolchain';
import Session from '../../database/models/Session';
import ToolchainSetting from '../../database/models/ToolchainSetting';
import ToolchainVersion from '../../database/models/ToolchainVersion';
import {
  MAX_TOOLCHAIN_VERSIONS,
  ProjectToolchainsInputSchema,
  ToolchainPatchSchema,
  ToolchainVersionSchema,
  VersionAddInputSchema,
  VersionCheckInputSchema,
} from '../../../shared/validation/Toolchains';
import type {
  ProjectToolchainsView,
  ToolchainsView,
  ToolchainVersionAdded,
  ToolchainVersionCheck,
  ToolchainVersionView,
  ToolchainView,
} from '../../../shared/validation/Toolchains';
import { publishHubRowUpdated, publishRowUpdated } from '../library/rowUpdated';
import { namesOf } from '../services/errors';
import { assertVersionForm } from './definition';
import type { ToolchainDefinition } from './definition';
import { ToolchainsError } from './errors';
import { imageTools } from './imageTools';
import { toolchains } from './toolchains';
import type { Toolchains } from './toolchains';
import { errorText } from '../../../shared/utils/errorText';
import { findOwned } from '../findOwned';

/*
 * Settings › Toolchains and a project's picks (docs/toolchains.md, "Settings, picks and install
 * state"). The settings are the hub's: a switch per catalog toolchain, off until the owner turns
 * it on, and the versions the owner allows, none until the owner adds one; a version is looked up
 * at its vendor before it is saved. A project picks allowed versions of toolchains that are on.
 *
 * The removal rules hold under concurrent writes the way Services' do (services/settings.ts
 * refuseInUse): a settings write that could strand a pick takes a share lock on projectToolchains
 * for its transaction, so a pick written first is seen, and a pick written meanwhile waits for it
 * and then reads the settings it left. A pick also holds a key-share lock on each allowed version
 * it points at, so no version leaves the list while the pick is being written; the database's
 * foreign key is the backstop.
 *
 * A write returns the full row, which the client swaps in, and the same row goes out as a
 * rowUpdated: a toolchain's row to every signed-in client (the settings are the hub's), a
 * project's picks to its owner's clients. An install that ends after its response goes out the
 * same way, as the toolchain's row.
 */

interface Use {
  toolchain: string;
  version: string;
  projectId: number;
  name: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const usesOf = async (
  where: { toolchain?: string; version?: string },
  transaction?: Transaction,
): Promise<Array<Use>> =>
  sequelize.query<Use>(
    `SELECT t."toolchain", t."version", p."id" AS "projectId", p."name"
       FROM "projectToolchains" t JOIN "projects" p ON p."id" = t."projectId"
      WHERE (CAST(:toolchain AS TEXT) IS NULL OR t."toolchain" = :toolchain)
        AND (CAST(:version AS TEXT) IS NULL OR t."version" = :version)
      ORDER BY p."name", p."id"`,
    {
      type: QueryTypes.SELECT,
      replacements: { toolchain: where.toolchain ?? null, version: where.version ?? null },
      ...(transaction === undefined ? {} : { transaction }),
    },
  );

const projectNames = (uses: ReadonlyArray<Use>): string =>
  namesOf([...new Set(uses.map(({ name }) => name))]);

const versionView = (
  ctx: Toolchains,
  definition: ToolchainDefinition,
  { version, allowed, verified }: { version: string; allowed: boolean; verified: boolean | null },
  uses: ReadonlyArray<Use>,
): ToolchainVersionView => ({
  version,
  allowed,
  verified,
  ...ctx.states.stateOf(definition, version),
  usedBy: uses
    .filter((use) => use.version === version)
    .map(({ projectId, name }) => ({ projectId, name })),
});

/*
 * One toolchain's row: its allowed versions in the order they were added, then the installs left in
 * the cache by versions no longer on the list, so the owner sees, and can remove, every install the
 * disk total counts.
 */
const toolchainView = (
  ctx: Toolchains,
  definition: ToolchainDefinition,
  {
    setting,
    allowed,
    uses,
  }: {
    setting: ToolchainSetting | null;
    allowed: ReadonlyArray<ToolchainVersion>;
    uses: ReadonlyArray<Use>;
  },
): ToolchainView => {
  const listed = new Set(allowed.map(({ version }) => version));
  const left = ctx.states
    .onDisk(definition)
    .filter((version) => !listed.has(version))
    .sort();
  const versions = [
    ...allowed.map((row) =>
      versionView(
        ctx,
        definition,
        { version: row.version, allowed: true, verified: row.verified },
        uses,
      ),
    ),
    ...left.map((version) =>
      versionView(ctx, definition, { version, allowed: false, verified: null }, uses),
    ),
  ];
  return {
    toolchain: definition.name,
    label: definition.label,
    vendor: definition.vendor,
    enabled: setting?.enabled ?? false,
    versions,
    diskBytes: versions.reduce((sum, one) => sum + (one.diskBytes ?? 0), 0),
    updatedAt: setting?.updatedAt.toISOString() ?? null,
    // read with the states above, in this one synchronous build, so the number and the states agree
    installRevision: ctx.states.revisionOf(definition.name),
  };
};

// the allowed versions in the order the owner added them
const ORDER: Order = [
  ['addedAt', 'ASC'],
  ['version', 'ASC'],
];

export const findToolchainsView = async (
  ctx: Toolchains = toolchains(),
): Promise<ToolchainsView> => {
  const [settings, versions, uses, tools] = await Promise.all([
    ToolchainSetting.findAll(),
    ToolchainVersion.findAll({ order: ORDER }),
    usesOf({}),
    imageTools(),
  ]);
  const views = ctx.registry.list().map((definition) =>
    toolchainView(ctx, definition, {
      setting: settings.find(({ toolchain }) => toolchain === definition.name) ?? null,
      allowed: versions.filter(({ toolchain }) => toolchain === definition.name),
      uses: uses.filter(({ toolchain }) => toolchain === definition.name),
    }),
  );
  return {
    toolchains: views,
    diskBytes: views.reduce((sum, one) => sum + one.diskBytes, 0),
    imageTools: tools,
  };
};

// One toolchain's row; an unknown toolchain throws ToolchainsError notFound.
export const findToolchainView = async (
  name: string,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainView> => {
  const definition = ctx.registry.get(name);
  const [setting, versions, uses] = await Promise.all([
    ToolchainSetting.findByPk(definition.name),
    ToolchainVersion.findAll({
      where: { toolchain: definition.name },
      order: ORDER,
    }),
    usesOf({ toolchain: definition.name }),
  ]);
  return toolchainView(ctx, definition, { setting, allowed: versions, uses });
};

// The row as it stands now, to every signed-in client; a failure is logged, never thrown, since
// it follows a write that has already happened.
export const publishToolchain = async (name: string, ctx: Toolchains): Promise<void> => {
  try {
    publishHubRowUpdated({
      type: 'rowUpdated',
      kind: 'toolchain',
      row: await findToolchainView(name, ctx),
    });
  } catch (error) {
    console.error(`Publishing the ${name} toolchain's row failed`, error);
  }
};

// The rows of the toolchains a deleted project picked, which no longer name it among their users.
// Never throws for a publish (publishToolchain logs); rejects only when the toolchains module
// cannot be made (TOOLCHAINS_ROOT unset), which the caller reports.
export const publishToolchains = async (
  names: ReadonlyArray<string>,
  ctx: Toolchains = toolchains(),
): Promise<void> => {
  await Promise.all(names.map(async (name) => publishToolchain(name, ctx)));
};

const changed = async (name: string, ctx: Toolchains): Promise<ToolchainView> => {
  const view = await findToolchainView(name, ctx);
  publishHubRowUpdated({ type: 'rowUpdated', kind: 'toolchain', row: view });
  return view;
};

// One settings write of a toolchain at a time, so the list a write checks is the list it changes.
const lockToolchain = async (name: string, transaction: Transaction): Promise<void> => {
  await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
    replacements: { key: `toolchainSettings:${name}` },
    transaction,
  });
};

// The settings row's updatedAt moved to now, the row made (switched off) when there is none.
const touch = async (name: string, transaction: Transaction): Promise<void> => {
  await sequelize.query(
    `INSERT INTO "toolchainSettings" ("toolchain") VALUES (:name)
     ON CONFLICT ("toolchain") DO UPDATE SET "updatedAt" = now()`,
    { replacements: { name }, transaction },
  );
};

/*
 * Turns a toolchain's switch on or off and returns its row. Off is refused while any project picks
 * one of its versions (toolchainInUse, naming the projects); its allowed versions and its installs
 * stay either way. Invalid input throws ValiError (400).
 */
export const setToolchainEnabled = async (
  name: string,
  input: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainView> => {
  const definition = ctx.registry.get(name);
  const { enabled } = v.parse(ToolchainPatchSchema, input);
  await sequelize.transaction(async (transaction) => {
    await lockToolchain(definition.name, transaction);
    if (!enabled) {
      await sequelize.query('LOCK TABLE "projectToolchains" IN SHARE MODE', { transaction });
      const uses = await usesOf({ toolchain: definition.name }, transaction);
      if (uses.length > 0) {
        throw new ToolchainsError(
          `${definition.label} can't be turned off: ${projectNames(uses)} ${uses.length === 1 ? 'picks a version' : 'pick versions'} of it. Take ${definition.label} off their Toolchains tab, then try again.`,
          'conflict',
          'toolchainInUse',
        );
      }
    }
    await ToolchainSetting.upsert(
      { toolchain: definition.name, enabled, updatedAt: new Date() },
      { transaction },
    );
  });
  return changed(definition.name, ctx);
};

// Why a version cannot join the list as it stands: already on it, or the list is full.
const refuseListed = (
  definition: ToolchainDefinition,
  version: string,
  listed: ReadonlyArray<ToolchainVersion>,
): void => {
  if (listed.some((row) => row.version === version)) {
    throw new ToolchainsError(
      `${definition.label} ${version} is already on the list`,
      'conflict',
      'versionAlreadyAllowed',
    );
  }
  if (listed.length >= MAX_TOOLCHAIN_VERSIONS) {
    throw new ToolchainsError(
      `${definition.label} allows at most ${MAX_TOOLCHAIN_VERSIONS} versions; remove one first`,
      'conflict',
      'tooManyVersions',
    );
  }
};

/*
 * Whether a version is at its vendor, looked up as addToolchainVersion would look it up (the same
 * refusals before the lookup, the same cache and deadline), with nothing saved and nothing
 * published. The Add version dialog asks this as the owner types; the add does its own lookup and
 * stays the authority, since the vendor's answer can change in between. Refused as an add is: a
 * version not in the definition's form (versionInvalid), one already on the list
 * (versionAlreadyAllowed) and a full list (tooManyVersions).
 */
export const checkToolchainVersion = async (
  name: string,
  input: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainVersionCheck> => {
  const definition = ctx.registry.get(name);
  const { version } = v.parse(VersionCheckInputSchema, input);
  assertVersionForm(definition, version);
  refuseListed(
    definition,
    version,
    await ToolchainVersion.findAll({ where: { toolchain: definition.name } }),
  );
  return { status: await ctx.checker.check(definition, version), vendor: definition.vendor };
};

/*
 * Adds a version to a toolchain's allowed list, looked up at its vendor first (versions.ts), and
 * returns the row with the lookup's answer. A version the vendor says it does not have is refused
 * (versionNotFound) and nothing is saved; one the vendor could not be asked about is saved
 * unverified, and its first install says whether it exists. Refused too: a version not in the
 * definition's form (versionInvalid), one already on the list (versionAlreadyAllowed), and a list
 * that is full (tooManyVersions). The switch is not touched: a toolchain that is off keeps its list.
 */
export const addToolchainVersion = async (
  name: string,
  input: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainVersionAdded> => {
  const definition = ctx.registry.get(name);
  const { version } = v.parse(VersionAddInputSchema, input);
  assertVersionForm(definition, version);
  // before the lookup, so a version already listed costs no call to the vendor
  refuseListed(
    definition,
    version,
    await ToolchainVersion.findAll({ where: { toolchain: definition.name } }),
  );
  // outside the transaction: a vendor may take seconds to answer
  const looked = await ctx.checker.check(definition, version);
  if (looked === 'notFound') {
    throw new ToolchainsError(
      `${definition.label} ${version} isn't on ${definition.vendor}. Check the number on its release list, then try again; nothing was saved.`,
      'invalid',
      'versionNotFound',
    );
  }
  await sequelize.transaction(async (transaction) => {
    await lockToolchain(definition.name, transaction);
    refuseListed(
      definition,
      version,
      await ToolchainVersion.findAll({ where: { toolchain: definition.name }, transaction }),
    );
    await ToolchainVersion.create(
      { toolchain: definition.name, version, verified: looked === 'found', addedAt: new Date() },
      { transaction },
    );
    await touch(definition.name, transaction);
  });
  const view = await changed(definition.name, ctx);
  return {
    ...view,
    checked: { version, verified: looked === 'found', vendor: definition.vendor },
  };
};

/*
 * Takes a version off a toolchain's allowed list and returns the row. Refused while any project
 * picks it (versionInUse, naming the projects). Its install, if any, stays in the cache and stays on
 * the row (allowed false) until its files are removed; a failure the hub remembered for it is
 * forgotten. A version not on the list changes nothing.
 */
export const removeToolchainVersion = async (
  name: string,
  rawVersion: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainView> => {
  const definition = ctx.registry.get(name);
  const version = v.parse(ToolchainVersionSchema, rawVersion);
  let removed = 0;
  await sequelize.transaction(async (transaction) => {
    await lockToolchain(definition.name, transaction);
    await sequelize.query('LOCK TABLE "projectToolchains" IN SHARE MODE', { transaction });
    const uses = await usesOf({ toolchain: definition.name, version }, transaction);
    if (uses.length > 0) {
      throw new ToolchainsError(
        `${definition.label} ${version} can't leave the list: ${projectNames(uses)} ${uses.length === 1 ? 'picks' : 'pick'} it. Take it off their Toolchains tab first.`,
        'conflict',
        'versionInUse',
      );
    }
    removed = await ToolchainVersion.destroy({
      where: { toolchain: definition.name, version },
      transaction,
    });
    if (removed > 0) await touch(definition.name, transaction);
  });
  // after the commit: the version is no longer listed, so an old failure of it is not shown again
  // if the owner adds it back (state.ts forget)
  if (removed > 0) ctx.states.forget(definition, version);
  return changed(definition.name, ctx);
};

/*
 * Starts installing an allowed version now, or retries one whose install failed, and returns the
 * row at once with the version installing; a version already installed is answered as it is. The
 * end, installed or failed, goes out as the toolchain's row; a version saved unverified is marked
 * verified once it installs. Refused for a version not on the allowed list (versionNotAllowed).
 */
export const installToolchainVersion = async (
  name: string,
  rawVersion: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainView> => {
  const definition = ctx.registry.get(name);
  const version = v.parse(ToolchainVersionSchema, rawVersion);
  assertVersionForm(definition, version);
  const allowed = await ToolchainVersion.findOne({
    where: { toolchain: definition.name, version },
  });
  if (allowed === null) {
    throw new ToolchainsError(
      `${definition.label} ${version} is not on the allowed list; add it in Settings › Toolchains first`,
      'conflict',
      'versionNotAllowed',
    );
  }
  if (ctx.states.stateOf(definition, version).state === 'installed') {
    return findToolchainView(definition.name, ctx);
  }
  // how the install ends reaches the clients as the toolchain's row, the failure on it
  void ctx.states.install(definition, version).then(
    async () => installEnded(definition, version, { installed: true }, ctx),
    async (error: unknown) => installEnded(definition, version, { installed: false, error }, ctx),
  );
  return changed(definition.name, ctx);
};

/*
 * What follows the end of an install, whoever asked for it (installToolchainVersion above, or a
 * launch, launch.ts): a version saved unverified that installed is marked verified, a failure is
 * logged, and the toolchain's row goes to every signed-in client, the failure on it. Never rejects.
 */
export const installEnded = async (
  definition: ToolchainDefinition,
  version: string,
  end: { installed: true } | { installed: false; error: unknown },
  ctx: Toolchains,
): Promise<void> => {
  if (end.installed) {
    try {
      await ToolchainVersion.update(
        { verified: true },
        { where: { toolchain: definition.name, version, verified: false } },
      );
    } catch (error) {
      console.error(`Marking ${definition.label} ${version} verified failed`, error);
    }
  } else {
    const { error } = end;
    console.warn(`Installing ${definition.label} ${version} failed: ${errorText(error)}`);
  }
  await publishToolchain(definition.name, ctx);
};

// How a refusal names the sessions holding a version: by title, as Services' do.
const sessionNames = async (holders: ReadonlyArray<string>): Promise<Array<string>> => {
  const ids = holders.filter((id) => UUID.test(id));
  const sessions =
    ids.length === 0
      ? []
      : await Session.findAll({ where: { id: ids }, attributes: ['id', 'title'] });
  return holders.map((id) => sessions.find((one) => one.id === id)?.title ?? 'an untitled session');
};

/*
 * Deletes a version's install from the cache and returns the row; the version stays on the list
 * (allowed versions install again at their next use). Refused while the version installs
 * (versionInstalling) and while a running session holds it (versionHeld, naming the sessions). A
 * version with no install changes nothing.
 */
export const removeToolchainFiles = async (
  name: string,
  rawVersion: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ToolchainView> => {
  const definition = ctx.registry.get(name);
  const version = v.parse(ToolchainVersionSchema, rawVersion);
  assertVersionForm(definition, version);
  const removal = ctx.states.removeFiles(definition, version);
  if ('refused' in removal) {
    if (removal.refused === 'installing') {
      throw new ToolchainsError(
        `${definition.label} ${version} is installing; remove its files once the install has finished`,
        'conflict',
        'versionInstalling',
      );
    }
    const { holders } = removal;
    throw new ToolchainsError(
      `${holders.length} running ${holders.length === 1 ? 'session uses' : 'sessions use'} ${definition.label} ${version}: ${namesOf(await sessionNames(holders))}. Remove its files when ${holders.length === 1 ? 'it ends' : 'they end'}.`,
      'conflict',
      'versionHeld',
    );
  }
  await removal.removed;
  return changed(definition.name, ctx);
};

// The project, when it is the user's; another user's answers as one that does not exist.
const ownProject = async (userId: number, projectId: number): Promise<Project> => {
  const project = await findOwned(
    Project,
    { id: projectId, userId },
    () => new ToolchainsError('No such project', 'notFound', 'projectNotFound'),
  );
  return project;
};

const picksView = async (
  projectId: number,
  ctx: Toolchains,
  transaction?: Transaction,
): Promise<ProjectToolchainsView> => {
  const rows = await ProjectToolchain.findAll({
    where: { projectId },
    order: [
      ['createdAt', 'ASC'],
      ['version', 'ASC'],
    ],
    ...(transaction === undefined ? {} : { transaction }),
  });
  const order = ctx.registry.list().map(({ name }) => name);
  const rank = (toolchain: string): number => {
    const at = order.indexOf(toolchain);
    return at === -1 ? order.length : at;
  };
  return {
    projectId,
    picks: rows
      .map(({ toolchain, version }) => ({ toolchain, version }))
      .sort((a, b) => rank(a.toolchain) - rank(b.toolchain)),
  };
};

// A project's picks; another user's project answers 404.
export const findProjectToolchains = async (
  userId: number,
  projectId: number,
  ctx: Toolchains = toolchains(),
): Promise<ProjectToolchainsView> => {
  await ownProject(userId, projectId);
  return picksView(projectId, ctx);
};

// One write of a project's picks at a time; held until the transaction ends, and taken again at no cost.
const lockProjectPicks = async (projectId: number, transaction: Transaction): Promise<void> => {
  await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
    replacements: { key: `projectToolchains:${projectId}` },
    transaction,
  });
};

interface PickChange {
  before: ProjectToolchainsView;
  after: ProjectToolchainsView;
}

/*
 * Writes a project's whole pick list inside the caller's transaction and answers the picks before
 * and after: a pick kept keeps its place, a new one is added, and one left out is removed. Every
 * pick must be an allowed version (versionNotAllowed) of a toolchain that is switched on
 * (toolchainDisabled); a refusal throws, and the caller's transaction then writes nothing. The
 * project's picks are locked for the transaction, so concurrent writes run one after another.
 * O(picks) queries, all over indexed keys.
 */
const writePicksIn = async (
  projectId: number,
  picks: ReadonlyArray<{ toolchain: string; version: string }>,
  ctx: Toolchains,
  transaction: Transaction,
): Promise<PickChange> => {
  const toolchainList = picks.map(({ toolchain }) => toolchain);
  const versionList = picks.map(({ version }) => version);
  const label = (toolchain: string): string => ctx.registry.find(toolchain)?.label ?? toolchain;
  await lockProjectPicks(projectId, transaction);
  const was = await picksView(projectId, ctx, transaction);
  // each picked version locked on the allowed list until this commits
  const allowed = await sequelize.query<{ toolchain: string; version: string }>(
    `SELECT v."toolchain", v."version"
         FROM "toolchainVersions" v
         JOIN unnest($1::text[], $2::text[]) AS p ("toolchain", "version")
           ON p."toolchain" = v."toolchain" AND p."version" = v."version"
          FOR KEY SHARE OF v`,
    { type: QueryTypes.SELECT, bind: [toolchainList, versionList], transaction },
  );
  const missing = picks.filter(
    (pick) =>
      !allowed.some((row) => row.toolchain === pick.toolchain && row.version === pick.version),
  );
  const [first] = missing;
  if (first !== undefined) {
    throw new ToolchainsError(
      `${label(first.toolchain)} ${first.version} is not an allowed version; allow it in Settings › Toolchains first`,
      'conflict',
      'versionNotAllowed',
    );
  }
  await sequelize.query(
    `DELETE FROM "projectToolchains" t
        WHERE t."projectId" = $1
          AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS p ("toolchain", "version")
                           WHERE p."toolchain" = t."toolchain" AND p."version" = t."version")`,
    { bind: [projectId, toolchainList, versionList], transaction },
  );
  await sequelize.query(
    `INSERT INTO "projectToolchains" ("projectId", "toolchain", "version")
       SELECT $1, p."toolchain", p."version" FROM unnest($2::text[], $3::text[]) AS p ("toolchain", "version")
       ON CONFLICT DO NOTHING`,
    { bind: [projectId, toolchainList, versionList], transaction },
  );
  // after the write: a switch-off that committed first is seen here, and one that comes after
  // waits for this commit behind its share lock, then sees these picks
  const off = await sequelize.query<{ toolchain: string }>(
    `SELECT DISTINCT p."toolchain" FROM unnest($1::text[]) AS p ("toolchain")
         LEFT JOIN "toolchainSettings" s ON s."toolchain" = p."toolchain"
        WHERE s."enabled" IS NOT TRUE
        ORDER BY p."toolchain"`,
    { type: QueryTypes.SELECT, bind: [toolchainList], transaction },
  );
  const [disabled] = off;
  if (disabled !== undefined) {
    throw new ToolchainsError(
      `${label(disabled.toolchain)} is switched off in Settings › Toolchains; turn it on there first`,
      'conflict',
      'toolchainDisabled',
    );
  }
  return { before: was, after: await picksView(projectId, ctx, transaction) };
};

// After the commit of a pick write: the project's picks to its owner's clients, and the rows of
// the toolchains whose picks changed, which name this project among their users.
const publishPickChange = async (
  userId: number,
  { before, after }: PickChange,
  ctx: Toolchains,
): Promise<void> => {
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'projectToolchains', row: after });
  const key = ({ toolchain, version }: { toolchain: string; version: string }): string =>
    `${toolchain} ${version}`;
  const had = new Set(before.picks.map(key));
  const has = new Set(after.picks.map(key));
  const moved = new Set(
    [
      ...before.picks.filter((pick) => !has.has(key(pick))),
      ...after.picks.filter((pick) => !had.has(key(pick))),
    ].map(({ toolchain }) => toolchain),
  );
  await Promise.all([...moved].map(async (toolchain) => publishToolchain(toolchain, ctx)));
};

/*
 * Replaces a project's picks with the list given and returns them. Every pick must be an allowed
 * version (versionNotAllowed) of a toolchain in the catalog (unknownToolchain) that is switched on
 * (toolchainDisabled); a refusal writes nothing. Invalid input throws ValiError (400); another
 * user's project answers 404.
 */
export const replaceProjectToolchains = async (
  userId: number,
  projectId: number,
  input: unknown,
  ctx: Toolchains = toolchains(),
): Promise<ProjectToolchainsView> => {
  const { picks } = v.parse(ProjectToolchainsInputSchema, input);
  for (const pick of picks) {
    if (ctx.registry.find(pick.toolchain) === null) {
      throw new ToolchainsError(`No toolchain "${pick.toolchain}"`, 'invalid', 'unknownToolchain');
    }
  }
  await ownProject(userId, projectId);
  const change = await sequelize.transaction(async (transaction) =>
    writePicksIn(projectId, picks, ctx, transaction),
  );
  await publishPickChange(userId, change, ctx);
  return change.after;
};

/*
 * Adds one pick to a project's picks inside the caller's transaction (an approved toolchain request,
 * toolchainRequestSpec.ts), keeping every pick it has. The pick is checked as a replace checks it
 * (versionNotAllowed, toolchainDisabled), and a pick the project has already is refused
 * (versionAlreadyPicked). Nothing is published: the caller does that after its commit
 * (publishProjectPicks).
 */
export const addProjectPickIn = async (
  projectId: number,
  pick: { toolchain: string; version: string },
  transaction: Transaction,
  ctx: Toolchains = toolchains(),
): Promise<void> => {
  await lockProjectPicks(projectId, transaction);
  const { picks } = await picksView(projectId, ctx, transaction);
  if (
    picks.some(({ toolchain, version }) => toolchain === pick.toolchain && version === pick.version)
  ) {
    throw new ToolchainsError(
      `${pick.toolchain} ${pick.version} is attached to the project already`,
      'conflict',
      'versionAlreadyPicked',
    );
  }
  await writePicksIn(projectId, [...picks, pick], ctx, transaction);
};

// A project's picks and the rows of the toolchains it picks, to the clients, after a write the
// caller committed. Never throws for a publish (publishToolchain logs); the picks are read now.
export const publishProjectPicks = async (
  userId: number,
  projectId: number,
  ctx: Toolchains = toolchains(),
): Promise<void> => {
  const view = await picksView(projectId, ctx);
  publishRowUpdated(userId, { type: 'rowUpdated', kind: 'projectToolchains', row: view });
  await publishToolchains(
    view.picks.map(({ toolchain }) => toolchain),
    ctx,
  );
};
