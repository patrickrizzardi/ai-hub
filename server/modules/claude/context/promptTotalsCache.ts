// cspell:words confrelid conrelid confdeltype
import { QueryTypes } from 'sequelize';
import type { AgentView } from '../../../../shared/validation/Agent';
import { sequelize } from '../../../database/models';
import HubSettings from '../../../database/models/HubSettings';
import {
  currentWriteSequence,
  loadTableCatalog,
  trackReads,
  writtenSince,
} from '../../../database/tableWrites';
import type { TableCatalog } from '../../../database/tableWrites';
import { promptTotals } from './contextBreakdown';
import type { MeasureMode } from './contextConstants';

export { measurementsInFlight, measurementsSettled } from './contextConstants';

type TotalsAnswer = Awaited<ReturnType<typeof promptTotals>>;

interface PromptTotal {
  tokens: number;
  complete: boolean;
}

export const PROMPT_TOTALS_MAX_AGE_MS = 5 * 60 * 1000;

interface Entry {
  agentFingerprint: string;
  startedAt: number;
  startSequence: number;
  tablesRead: Set<string>;
  tablesCascadedFrom: Set<string>;
  validUntil: number;
  total: PromptTotal;
}

const entries = new Map<string, Entry>();

const entryKey = (userId: number, agentId: number): string => `${userId}:${agentId}`;

const fingerprintOf = (agent: AgentView): string => String(Bun.hash(JSON.stringify(agent)));

const hubSettingsTable = (): string => {
  const name = HubSettings.getTableName();
  return typeof name === 'string' ? name : name.tableName;
};

let foreignKeyParents: Promise<Map<string, Array<string>>> | null = null;

const loadForeignKeyParents = async (): Promise<Map<string, Array<string>>> => {
  const rows = await sequelize.query<{ child: string; parent: string }>(
    `SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent
       FROM pg_constraint WHERE contype = 'f' AND confdeltype IN ('c', 'n', 'd')`,
    { type: QueryTypes.SELECT },
  );
  const parents = new Map<string, Array<string>>();
  for (const { child, parent } of rows) {
    const childName = child.replaceAll('"', '');
    parents.set(childName, [...(parents.get(childName) ?? []), parent.replaceAll('"', '')]);
  }
  return parents;
};

const tableForeignKeyParents = async (): Promise<Map<string, Array<string>>> => {
  if (foreignKeyParents === null) {
    const loading = loadForeignKeyParents();
    foreignKeyParents = loading;
    loading.catch(() => {
      if (foreignKeyParents === loading) foreignKeyParents = null;
    });
  }
  return foreignKeyParents;
};

const withForeignKeyAncestors = (
  tables: Iterable<string>,
  parentsOf: Map<string, Array<string>>,
): Set<string> => {
  const reached = new Set<string>();
  const pending = [...tables];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (reached.has(next)) continue;
    reached.add(next);
    pending.push(...(parentsOf.get(next) ?? []));
  }
  return reached;
};

const soonestExpiry = async (
  userId: number,
  tablesWithExpiry: Set<string>,
  catalog: TableCatalog,
  since: number,
): Promise<number> => {
  const soonest = await Promise.all(
    [...tablesWithExpiry].map(async (table) => {
      const userFilter = catalog.expiringTables.get(table)?.scopedToUser
        ? `"userId" = $userId::bigint AND `
        : '';
      const [row] = await sequelize.query<{ soonest: Date | null }>(
        `SELECT MIN("expiresAt") AS "soonest" FROM ${sequelize.getQueryInterface().quoteIdentifier(table)}
          WHERE ${userFilter}"expiresAt" > $since::timestamptz`,
        { type: QueryTypes.SELECT, bind: { userId, since: new Date(since) } },
      );
      return row?.soonest?.getTime() ?? Number.POSITIVE_INFINITY;
    }),
  );
  return Math.min(Number.POSITIVE_INFINITY, ...soonest);
};

const isFresh = (entry: Entry, agentFingerprint: string, now: number): boolean =>
  entry.agentFingerprint === agentFingerprint &&
  now < entry.validUntil &&
  now - entry.startedAt < PROMPT_TOTALS_MAX_AGE_MS &&
  !writtenSince(entry.startSequence, entry.tablesRead, entry.tablesCascadedFrom);

export const clearPromptTotalsCache = (): void => {
  entries.clear();
};

export const cachedPromptTotals = async (
  userId: number,
  agents: Array<AgentView>,
  now: number = Date.now(),
  mode: MeasureMode = 'wait',
): Promise<TotalsAnswer> => {
  const totals = new Map<number, PromptTotal>();
  const missing: Array<{ agent: AgentView; agentFingerprint: string }> = [];
  for (const agent of agents) {
    const agentFingerprint = fingerprintOf(agent);
    const entry = entries.get(entryKey(userId, agent.id));
    if (entry !== undefined && isFresh(entry, agentFingerprint, now)) {
      totals.set(agent.id, entry.total);
    } else {
      missing.push({ agent, agentFingerprint });
    }
  }
  if (missing.length === 0) return { ok: true, value: totals };

  const [parentsOf, catalog] = await Promise.all([
    tableForeignKeyParents(),
    loadTableCatalog(sequelize),
  ]);
  const startSequence = currentWriteSequence();
  const computed = await trackReads(async () =>
    promptTotals(
      userId,
      missing.map(({ agent }) => agent),
      mode,
    ),
  );
  if (!computed.value.ok) return computed.value;
  const tablesRead = new Set([...computed.tablesRead, hubSettingsTable()]);
  const tablesCascadedFrom = withForeignKeyAncestors(tablesRead, parentsOf);
  const validUntil = await soonestExpiry(userId, computed.tablesWithExpiry, catalog, now);
  for (const { agent, agentFingerprint } of missing) {
    const total = computed.value.value.get(agent.id);
    if (total === undefined) throw new Error(`No prompt total computed for agent ${agent.id}`);
    totals.set(agent.id, total);
    const key = entryKey(userId, agent.id);
    if (total.complete) {
      entries.set(key, {
        agentFingerprint,
        startedAt: now,
        startSequence,
        tablesRead,
        tablesCascadedFrom,
        validUntil,
        total,
      });
    } else {
      entries.delete(key);
    }
  }
  return { ok: true, value: totals };
};
