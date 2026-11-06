import type { Transaction } from 'sequelize';
import { sequelize } from '../models';

/*
 * Toolchains (docs/toolchains.md, server/modules/toolchains/, shared/validation/Toolchains.ts): the
 * owner's hub-wide settings for each catalog toolchain and each project's picks of its versions.
 * Three new tables; nothing that exists changes.
 *
 *  - toolchainSettings: one row per catalog toolchain the owner has changed, keyed by the
 *    definition's name. A toolchain with no row is off, so one added to the catalog needs no
 *    migration. updatedAt is when the owner last changed the toolchain's settings, its versions
 *    included.
 *  - toolchainVersions: the versions the owner allows, one row each, in the order they were added
 *    (addedAt). The database holds a version to the form the cache can use as a folder name (the
 *    same as server/modules/toolchains/paths.ts: a letter or digit first, then letters, digits, `.`,
 *    `+`, `_` and `-`, at most 64), so no stored version can be `.`, `..` or hold a slash; each
 *    definition's narrower form is the code's. verified is whether the vendor listed it when it was
 *    added (false when the vendor could not be asked), set true once an install proves it. The cap
 *    of 20 per toolchain is the code's, under its per-toolchain lock.
 *  - projectToolchains: a project's picks, one row per (project, toolchain, version). A pick points
 *    at its allowed version, so the database refuses a pick of a version that is not allowed, and
 *    refuses to remove an allowed version while a project picks it (the code refuses first, naming
 *    the projects). That a picked toolchain stays switched on is the code's. Deleting the project
 *    deletes its picks.
 *
 * What is installed is not here: the cache volume is the truth for that, one folder per version
 * with its pin (paths.ts).
 *
 * The down drops the three tables, and with them the owner's toolchain settings and every
 * project's picks, which a later up starts again from nothing (every toolchain off, no versions,
 * no picks). The installs in the cache volume are not touched; after a later up they are listed as
 * installs of versions that are not allowed, and their files can be removed from Settings ›
 * Toolchains.
 */

const run = async (transaction: Transaction, sql: string): Promise<void> => {
  await sequelize.query(sql, { transaction });
};

const TOOLCHAIN = `'^[a-z][a-z0-9-]{0,31}$'`;
const VERSION = `'^[A-Za-z0-9][A-Za-z0-9.+_-]{0,63}$'`;

export const up = async (transaction: Transaction): Promise<void> => {
  await run(
    transaction,
    `CREATE TABLE "toolchainSettings" (
       "toolchain" TEXT PRIMARY KEY,
       "enabled" BOOLEAN NOT NULL DEFAULT false,
       "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "toolchainSettings_toolchain_check" CHECK ("toolchain" ~ ${TOOLCHAIN})
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "toolchainVersions" (
       "toolchain" TEXT NOT NULL,
       "version" TEXT NOT NULL,
       "verified" BOOLEAN NOT NULL,
       "addedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "toolchainVersions_pkey" PRIMARY KEY ("toolchain", "version"),
       CONSTRAINT "toolchainVersions_toolchain_check" CHECK ("toolchain" ~ ${TOOLCHAIN}),
       CONSTRAINT "toolchainVersions_version_check" CHECK ("version" ~ ${VERSION})
     )`,
  );
  await run(
    transaction,
    `CREATE TABLE "projectToolchains" (
       "projectId" BIGINT NOT NULL,
       "toolchain" TEXT NOT NULL,
       "version" TEXT NOT NULL,
       "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
       CONSTRAINT "projectToolchains_pkey" PRIMARY KEY ("projectId", "toolchain", "version"),
       CONSTRAINT "projectToolchains_project_fkey" FOREIGN KEY ("projectId")
         REFERENCES "projects" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
       CONSTRAINT "projectToolchains_version_fkey" FOREIGN KEY ("toolchain", "version")
         REFERENCES "toolchainVersions" ("toolchain", "version")
     )`,
  );
  // a version's picks: the foreign key's check on a version's removal, and the settings' guards
  await run(
    transaction,
    `CREATE INDEX "projectToolchains_toolchain_version"
       ON "projectToolchains" ("toolchain", "version")`,
  );
};

export const down = async (transaction: Transaction): Promise<void> => {
  await run(transaction, `DROP TABLE "projectToolchains"`);
  await run(transaction, `DROP TABLE "toolchainVersions"`);
  await run(transaction, `DROP TABLE "toolchainSettings"`);
};
