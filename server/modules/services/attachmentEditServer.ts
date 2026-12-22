import { sequelize } from '../../database/models';
import { deleteDatabases, guarded, reasonOf, writeDatabases } from './attachmentRows';
import type { Loaded, NewDatabase } from './attachmentRows';
import { markProvisioned, provisionUsers } from './attachmentProvision';
import type { AdminTarget, ServiceDefinition } from './definition';
import type { Attempts } from './madeByAttempt';

export interface PutBack {
  remade: Array<string>;
  gone: Array<string> | null;
  failed: unknown;
  kept: Array<string>;
}

export const writeAdded = async (
  loaded: Loaded,
  adding: ReadonlyArray<NewDatabase>,
  label: string,
): Promise<void> =>
  guarded(async () =>
    sequelize.transaction(async (transaction) => {
      const { attachment, databases } = loaded;
      await writeDatabases(transaction, {
        userId: attachment.userId,
        projectId: attachment.projectId,
        attachmentId: attachment.id,
        instanceId: attachment.instanceId,
        label,
        databases: adding,
        positionFrom: Math.max(-1, ...databases.map(({ position }) => position)) + 1,
        first: null,
      });
      await markProvisioned(attachment.id, false, transaction);
    }),
  );

const deleteAdded = async (loaded: Loaded, adding: ReadonlyArray<NewDatabase>): Promise<void> =>
  sequelize.transaction(async (transaction) =>
    deleteDatabases(
      transaction,
      loaded.attachment,
      adding.map(({ id }) => id),
    ),
  );

export interface PutBackInputs {
  definition: ServiceDefinition;
  admin: AdminTarget;
  loaded: Loaded;
  passwords: ReadonlyMap<string, string>;
  attempt: Attempts;
  adding: ReadonlyArray<NewDatabase>;
  scrub: (text: string) => string;
}

export const putBackServer = async (
  { definition, admin, loaded, passwords, attempt, adding, scrub }: PutBackInputs,
  dropBegan: boolean,
): Promise<PutBack> => {
  const { attachment, databases } = loaded;
  const own = databases.map(({ name }) => name);
  const added = adding.map(({ name }) => name);
  const back: PutBack = { remade: [], gone: null, failed: null, kept: [] };
  if (dropBegan) {
    try {
      const created = await provisionUsers(definition, admin, loaded, passwords);
      back.remade = created.filter((name) => own.includes(name));
    } catch (error) {
      back.failed = error;
    }
  }
  try {
    back.gone = (await attempt.undo()).gone;
  } catch (error) {
    console.error(`Taking back a failed edit's new databases failed: ${scrub(reasonOf(error))}`);
    back.kept = added;
    return back;
  }
  try {
    await deleteAdded(loaded, adding);
    await markProvisioned(attachment.id, back.failed === null);
  } catch (error) {
    console.error(
      `Deleting the rows of a failed edit's new databases failed: ${scrub(reasonOf(error))}`,
    );
    back.kept = added;
  }
  return back;
};
export const dropRemoved = async ({
  definition,
  admin,
  loaded,
  removed,
  added,
}: {
  definition: ServiceDefinition;
  admin: AdminTarget;
  loaded: Loaded;
  removed: ReadonlyArray<string>;
  added: ReadonlyArray<string>;
}): Promise<Array<string>> => {
  const { attachment, databases } = loaded;
  const keep = [
    ...databases.map(({ name }) => name).filter((name) => !removed.includes(name)),
    ...added,
  ];
  const dropped: Array<string> = [];
  for (const name of removed) {
    const row = databases.find((database) => database.name === name);
    const dbUser = row?.dbUser ?? attachment.dbUser;
    dropped.push(
      ...(await definition.dropDatabases(admin, {
        user: dbUser,
        databases: [name],
        keep: [...keep, ...removed.filter((other) => other !== name)],
      })),
    );
    if (dbUser !== attachment.dbUser) {
      await definition.revert(admin, {
        user: dbUser,
        databases: [],
        revoke: [],
        regrant: [],
        dropUser: true,
      });
    }
  }
  return dropped;
};
