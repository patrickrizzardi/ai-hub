import { Op } from 'sequelize';
import Agent from '../../database/models/Agent';
import Rule from '../../database/models/Rules';
import Runbook from '../../database/models/Runbook';
import { renderPromptHeader, renderPromptRule } from './promptText';
import { isHubTool } from '../../../shared/validation/Claude';
import { measureTokens, measureToolTokens } from '../claude/tokenMeter';
import { findUnmeasuredNoteIds, measureNote } from '../notes/counts';
import { findItemAgents } from './agents';
import { pushAgents } from './agentStatus';
import { publishRowUpdated } from './rowUpdated';
import { viewOfRule } from './rules';
import { viewOfRunbook } from './runbooks';

export type LibraryTable = 'rules' | 'runbooks';

const findRow = async (table: LibraryTable, id: number): Promise<Rule | Runbook | null> =>
  table === 'rules' ? Rule.findByPk(id) : Runbook.findByPk(id);

const findUnmeasuredIds = async (table: LibraryTable): Promise<Array<number>> => {
  const options = {
    attributes: ['id'],
    where: { [Op.or]: [{ headerTokens: null }, { contentTokens: null }] },
  };
  const rows = table === 'rules' ? await Rule.findAll(options) : await Runbook.findAll(options);
  return rows.map((row) => row.id);
};

const writeCount = async (
  table: LibraryTable,
  values: { headerTokens: number } | { contentTokens: number },
  where:
    | { id: number; content: string }
    | { id: number; name: string; content: string }
    | { id: number; name: string; description: string },
): Promise<boolean> => {
  const options = { where, silent: true };
  const [count] =
    table === 'rules' ? await Rule.update(values, options) : await Runbook.update(values, options);
  return count === 1;
};

const contentText = (table: LibraryTable, row: { name: string; content: string }): string =>
  table === 'rules' ? renderPromptRule(row) : row.content;

export const storeContentTokens = async (
  table: LibraryTable,
  id: number,
  measuredOn: { name: string; content: string },
  tokens: number,
): Promise<boolean> =>
  writeCount(
    table,
    { contentTokens: tokens },
    table === 'rules'
      ? { id, name: measuredOn.name, content: measuredOn.content }
      : { id, content: measuredOn.content },
  );

export const storeHeaderTokens = async (
  table: LibraryTable,
  id: number,
  header: { name: string; description: string },
  tokens: number,
): Promise<boolean> =>
  writeCount(
    table,
    { headerTokens: tokens },
    { id, name: header.name, description: header.description },
  );

export const measureRow = async (table: LibraryTable, id: number): Promise<void> => {
  const row = await findRow(table, id);
  if (row === null) return;

  const needHeader = row.headerTokens === null;
  const needContent = row.contentTokens === null;
  if (!needHeader && !needContent) return;

  const [header = 0, content = 0] = await measureTokens(
    [needHeader ? renderPromptHeader(row) : '', needContent ? contentText(table, row) : ''],
    row.userId,
  );
  const stored = [
    needHeader && (await storeHeaderTokens(table, id, row, header)),
    needContent && (await storeContentTokens(table, id, row, content)),
  ];
  if (stored.includes(true)) {
    try {
      await pushRow(table, row.userId, id);
    } catch (error) {
      console.error(`Pushing ${table} ${id} after its count landed failed`, error);
    }
  }
};

const pushItemAgents = async (
  userId: number,
  kind: 'rule' | 'runbook',
  id: number,
): Promise<void> => {
  const getters = (await findItemAgents(userId, kind)).get(id) ?? [];
  await pushAgents(
    userId,
    getters.map((agent) => agent.id),
  );
};

const pushRow = async (table: LibraryTable, userId: number, id: number): Promise<void> => {
  if (table === 'rules') {
    const row = await Rule.findByPk(id);
    if (row === null) return;
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'rule',
      row: await viewOfRule(row),
    });
    await pushItemAgents(userId, 'rule', id);
  } else {
    const row = await Runbook.findByPk(id);
    if (row === null) return;
    publishRowUpdated(userId, {
      type: 'rowUpdated',
      kind: 'runbook',
      row: await viewOfRunbook(row),
    });
    await pushItemAgents(userId, 'runbook', id);
  }
};

export const agentCounts = async (
  agent: Agent,
): Promise<{ definitionTokens: number; toolsTokens: number; stored: boolean }> => {
  const { id, userId, definition, tools, definitionTokens, toolsTokens } = agent;
  if (definitionTokens !== null && toolsTokens !== null) {
    return { definitionTokens, toolsTokens, stored: false };
  }

  const [measuredDefinition = 0, measuredTools] = await Promise.all([
    definitionTokens ?? measureTokens([definition], userId).then(([n]) => n),
    toolsTokens ??
      measureToolTokens(
        tools.filter((name) => !isHubTool(name)),
        userId,
      ),
  ]);
  let stored = false;
  if (definitionTokens === null) {
    const [count] = await Agent.update(
      { definitionTokens: measuredDefinition },
      { where: { id, definition }, silent: true },
    );
    stored ||= count === 1;
  }
  if (toolsTokens === null) {
    const [count] = await Agent.update(
      { toolsTokens: measuredTools },
      { where: { id, tools }, silent: true },
    );
    stored ||= count === 1;
  }
  return { definitionTokens: measuredDefinition, toolsTokens: measuredTools, stored };
};

export const measureAgent = async (id: number): Promise<void> => {
  const agent = await Agent.findByPk(id);
  if (agent === null) return;
  if ((await agentCounts(agent)).stored) {
    await pushAgents(agent.userId, [id]);
  }
};

const findUnmeasuredAgentIds = async (): Promise<Array<number>> => {
  const rows = await Agent.findAll({
    attributes: ['id'],
    where: { [Op.or]: [{ definitionTokens: null }, { toolsTokens: null }] },
  });
  return rows.map((row) => row.id);
};

export const measureMissing = async (
  skip: ReadonlySet<string> = new Set(),
): Promise<{ measured: number; failed: Array<string> }> => {
  let measured = 0;
  const failed: Array<string> = [];
  const attempt = async (label: string, measure: () => Promise<void>): Promise<void> => {
    if (skip.has(label)) return;
    try {
      await measure();
      measured += 1;
    } catch (error) {
      failed.push(label);
      console.error(`Measuring ${label} failed`, error);
    }
  };
  for (const table of ['rules', 'runbooks'] as const) {
    for (const id of await findUnmeasuredIds(table)) {
      await attempt(`${table}:${id}`, async () => measureRow(table, id));
    }
  }
  for (const id of await findUnmeasuredAgentIds()) {
    await attempt(`agents:${id}`, async () => measureAgent(id));
  }
  const unmeasuredNotes = await findUnmeasuredNoteIds();
  if (!unmeasuredNotes.ok) throw unmeasuredNotes.error.cause ?? unmeasuredNotes.error;
  for (const id of unmeasuredNotes.value) {
    await attempt(`notes:${id}`, async () => {
      const result = await measureNote(id);
      if (!result.ok) throw result.error.cause ?? result.error;
    });
  }
  return { measured, failed };
};
