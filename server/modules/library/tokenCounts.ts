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

/*
 * Measures the token counts of rules, runbooks (headerTokens and contentTokens) and agents
 * (definitionTokens and toolsTokens); notes (headerTokens and contentTokens, measured on their own
 * text) are measured by notes/counts.ts, which measureMissing calls. A count is null until it is measured, and the database nulls
 * it again when the text it was measured on changes (migrations 16 and 18), so a null is the
 * signal that a row needs measuring and no writer has to say so. Measuring takes seconds (it boots a throwaway
 * session), which is why countWorker.ts does it in the background. A count is written only where
 * the text is still the text that was measured, so a slow measurement of old text can never
 * store a count on text that has been edited since.
 *
 * A count that lands is pushed to the row's owner as a "row updated" message carrying the fresh
 * row (rowUpdated.ts), once for a row however many of its counts landed in the one pass: the save
 * that created the text already answered with the counts null.
 */

export type LibraryTable = 'rules' | 'runbooks';

// Rules and runbooks share every column used here, so each helper picks the model by table and
// the rest is the same call.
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

// silent: a count is bookkeeping, not an edit, so the row's updatedAt stays put. Returns false
// when no row matched `where`, that is, when the text changed under the measurement.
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

/*
 * The text a row's contentTokens is measured on. A rule is sent in full, as renderPromptRule renders it
 * (context/alwaysRules.ts), so its count is the count of that text, name included. A runbook's
 * body is not sent yet, so its count is of the body alone.
 */
const contentText = (table: LibraryTable, row: { name: string; content: string }): string =>
  table === 'rules' ? renderPromptRule(row) : row.content;

export const storeContentTokens = async (
  table: LibraryTable,
  id: number,
  measuredOn: { name: string; content: string },
  tokens: number,
): Promise<boolean> =>
  // a rule's count covers its name too, so it is written only where the name is still the same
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
  // named, not spread: `header` can be a model instance, whose own fields are not columns
  writeCount(
    table,
    { headerTokens: tokens },
    { id, name: header.name, description: header.description },
  );

/*
 * Measures whichever of the row's two counts is null and stores them. A row that no longer exists,
 * or whose counts are both present, is left alone. Throws when the measurement itself fails; the
 * counts then stay null, and measureMissing picks the row up again.
 */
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
  // each store says whether it landed: it does not when the text changed under the measurement
  const stored = [
    needHeader && (await storeHeaderTokens(table, id, row, header)),
    needContent && (await storeContentTokens(table, id, row, content)),
  ];
  if (stored.includes(true)) {
    // the counts are stored: a failed push must not mark the row unmeasured and rest it, and the
    // client's next reload reads the counts anyway
    try {
      await pushRow(table, row.userId, id);
    } catch (error) {
      console.error(`Pushing ${table} ${id} after its count landed failed`, error);
    }
  }
};

// A rule's or runbook's count is part of the prompt total of every agent that gets it, so those
// agents' rows follow it (agentStatus.ts), one rowUpdated each.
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

// Sends the row as it is now to its owner. A row deleted since the count landed has nothing to send.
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

// An agent's two counts, measuring and storing whichever is null. Each is written only where the
// text is still the text that was measured, so an edit that lands mid-measurement keeps its null.
// toolsTokens covers the SDK's tools only: the hub's own tools in the list are code, not the
// agent's text, and the context breakdown measures them on its own (context/contextConstants.ts).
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

/*
 * Measures every rule, runbook, agent and note that still has a null count, one row at a time: each row
 * boots up to three throwaway sessions. A row is named `table:id`; those in `skip` are left alone
 * this pass (the caller's way of resting a row that keeps failing). Returns how many rows it
 * measured and the names of those that failed, which are logged and left null.
 */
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
  // notes are their own module (notes/counts.ts), which answers a refusal as a value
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
