import { AsyncLocalStorage } from 'node:async_hooks';
import { QueryTypes } from 'sequelize';
import type { QueryOptions, Sequelize } from 'sequelize';
import { tablesWrittenByTriggersOn } from './triggerWrites';

interface ReadTracker {
  tablesRead: Set<string>;
  tablesWithExpiry: Set<string>;
}

const readTracker = new AsyncLocalStorage<ReadTracker>();
const lastWriteSequence = new Map<string, number>();
const lastDeleteSequence = new Map<string, number>();
let writeSequence = 0;

let knownTables = new Set<string>();
let knownModelCount = -1;

export interface TableCatalog {
  tables: Set<string>;
  expiringTables: Map<string, { scopedToUser: boolean }>;
}

let catalog: Promise<TableCatalog> | null = null;
let loadedCatalog: TableCatalog | null = null;

const SELECT_STATEMENT = /^\s*SELECT\b/i;
const WITH_STATEMENT = /^\s*WITH\b/i;
const ROW_LOCK = /\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/gi;
const WRITING_KEYWORD = /\b(?:INSERT|UPDATE|DELETE)\b/i;
const SINGLE_TABLE_WRITE =
  /^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:ONLY\s+)?(?:"public"\.)?(?:"([^"]+)"|(\w+))/i;
const DELETING_VERB = /^(?:DELETE|TRUNCATE)/i;
const QUOTED_IDENTIFIER = /"([^"]+)"/g;
const EXPIRY_COLUMN = '"expiresAt"';

const tableNameOf = (name: string | { tableName: string }): string =>
  typeof name === 'string' ? name : name.tableName;

const loadCatalog = async (sequelize: Sequelize): Promise<TableCatalog> => {
  const [tableRows, columnRows] = await Promise.all([
    sequelize.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
      { type: QueryTypes.SELECT },
    ),
    sequelize.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('expiresAt', 'userId')`,
      { type: QueryTypes.SELECT },
    ),
  ]);
  const scopedToUser = new Set(
    columnRows
      .filter(({ column_name }) => column_name === 'userId')
      .map(({ table_name }) => table_name),
  );
  return {
    tables: new Set(tableRows.map(({ tablename }) => tablename)),
    expiringTables: new Map(
      columnRows
        .filter(({ column_name }) => column_name === 'expiresAt')
        .map(({ table_name }) => [table_name, { scopedToUser: scopedToUser.has(table_name) }]),
    ),
  };
};

export const loadTableCatalog = async (sequelize: Sequelize): Promise<TableCatalog> => {
  if (catalog === null) {
    const loading = loadCatalog(sequelize);
    catalog = loading;
    loading.then(
      (loaded) => {
        loadedCatalog = loaded;
      },
      () => {
        if (catalog === loading) catalog = null;
      },
    );
  }
  return catalog;
};

const tableNamesOf = (sequelize: Sequelize): Set<string> => {
  if (loadedCatalog !== null) return loadedCatalog.tables;
  const models = Object.values(sequelize.models);
  if (models.length !== knownModelCount) {
    knownTables = new Set(models.map((model) => tableNameOf(model.getTableName())));
    knownModelCount = models.length;
  }
  return knownTables;
};

const readsOnly = (sql: string): boolean =>
  SELECT_STATEMENT.test(sql) ||
  (WITH_STATEMENT.test(sql) && !WRITING_KEYWORD.test(sql.replaceAll(ROW_LOCK, '')));

const quotedTablesIn = (sql: string, tables: Set<string>): Set<string> => {
  const found = new Set<string>();
  for (const [, name] of sql.matchAll(QUOTED_IDENTIFIER)) {
    if (name !== undefined && tables.has(name)) found.add(name);
  }
  return found;
};

interface TableWrite {
  tables: Set<string>;
  deletes: boolean;
}

const tablesWrittenBy = (sql: string, tables: Set<string>): TableWrite => {
  const target = SINGLE_TABLE_WRITE.exec(sql);
  const name = target?.[2] ?? target?.[3];
  if (target?.[1] !== undefined && name !== undefined) {
    return {
      tables: tables.has(name) ? new Set([name]) : new Set(),
      deletes: DELETING_VERB.test(target[1]),
    };
  }
  return { tables: quotedTablesIn(sql, tables), deletes: true };
};

const recordWrite = ({ tables, deletes }: TableWrite): void => {
  writeSequence += 1;
  for (const table of tables) {
    lastWriteSequence.set(table, writeSequence);
    if (deletes) lastDeleteSequence.set(table, writeSequence);
    for (const triggered of tablesWrittenByTriggersOn(table)) {
      lastWriteSequence.set(triggered, writeSequence);
    }
  }
};

type TableWriteListener = (tables: ReadonlySet<string>) => void;

const writeListeners = new Set<{ tables: ReadonlySet<string>; listener: TableWriteListener }>();

export const onTableWritten = (
  tables: ReadonlyArray<string>,
  listener: TableWriteListener,
): (() => void) => {
  const entry = { tables: new Set(tables), listener };
  writeListeners.add(entry);
  return () => {
    writeListeners.delete(entry);
  };
};

const notifyWriteListeners = (written: ReadonlySet<string>): void => {
  for (const { tables, listener } of writeListeners) {
    const touched = new Set([...written].filter((table) => tables.has(table)));
    if (touched.size === 0) continue;
    try {
      listener(touched);
    } catch (error) {
      console.error('A table write listener failed', error);
    }
  }
};

export const currentWriteSequence = (): number => writeSequence;

export const writtenSince = (
  sequence: number,
  tablesRead: Iterable<string>,
  tablesCascadedFrom: Iterable<string>,
): boolean => {
  for (const table of tablesRead) {
    if ((lastWriteSequence.get(table) ?? 0) > sequence) return true;
  }
  for (const table of tablesCascadedFrom) {
    if ((lastDeleteSequence.get(table) ?? 0) > sequence) return true;
  }
  return false;
};

export const trackReads = async <Result>(
  work: () => Promise<Result>,
): Promise<{ value: Result; tablesRead: Set<string>; tablesWithExpiry: Set<string> }> => {
  const tracker: ReadTracker = { tablesRead: new Set(), tablesWithExpiry: new Set() };
  const value = await readTracker.run(tracker, work);
  return { value, ...tracker };
};

export const trackTableWrites = (sequelize: Sequelize): void => {
  sequelize.addHook('afterQuery', (options: QueryOptions, query: unknown) => {
    const { sql } = query as { sql?: unknown };
    if (typeof sql !== 'string') return;
    const tables = tableNamesOf(sequelize);
    if (readsOnly(sql)) {
      const tracker = readTracker.getStore();
      if (tracker === undefined) return;
      const tablesRead = quotedTablesIn(sql, tables);
      for (const table of tablesRead) tracker.tablesRead.add(table);
      if (sql.includes(EXPIRY_COLUMN)) {
        for (const table of tablesRead) {
          if (loadedCatalog?.expiringTables.has(table) === true) {
            tracker.tablesWithExpiry.add(table);
          }
        }
      }
      return;
    }
    const written = tablesWrittenBy(sql, tables);
    if (written.tables.size === 0) return;
    recordWrite(written);
    const { transaction } = options;
    if (transaction === undefined || transaction === null) {
      notifyWriteListeners(written.tables);
      return;
    }
    transaction.afterCommit(() => {
      recordWrite(written);
      notifyWriteListeners(written.tables);
    });
  });
};
