// cspell:words pytest
import type { UsageBashRow, UsageToolRow, UsageTools } from '@shared/validation/UsageTools';
import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';

import { bucketTitle, sparkLabel } from '../logic/buckets';
import { formatTd } from '../logic/format';
import type { TestRow } from '../logic/tools';
import { bashColumns, testChips, testColumns, toolChips, toolColumns } from '../logic/tools';
import { Spark } from './Spark';
import type { TabTableSpec } from './TabTable';

/*
 * The Tools tab's three tables as `TabTableSpec`s (docs/mockups/usage.html, `tabToolCalls`): test
 * runs by project, every tool, and the Bash commands by group. The columns, chips and the figures'
 * wording are `logic/tools.ts`; this adds how a name, a chip and the small chart are drawn.
 */

/** The widest a bar of the small chart is, and the width its whole row of bars may take. */
const SPARK_MOST = 9;
const SPARK_ROW = 130;

const Code = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="font-mono">{children}</span>
);

const mono = (text: string): ReactElement => (
  <b className="max-w-[340px] truncate font-mono font-medium">{text}</b>
);

export const testSpec = (data: UsageTools, timeZone: string): TabTableSpec<TestRow> => {
  const names = data.buckets.map((bucket) => bucketTitle(data.size, bucket.from, timeZone));
  return {
    id: 'tools-tests',
    title: 'Tests by project',
    sub: (
      <>
        A test run is a Bash call whose command runs a test suite or the project’s checks:{' '}
        <Code>bun test</Code> and <Code>bun run test</Code> (on their own or inside{' '}
        <Code>docker compose exec</Code> or <Code>run</Code>), <Code>pytest</Code>,{' '}
        <Code>jest</Code>, <Code>vitest</Code>, <Code>cargo test</Code>, <Code>go test</Code>,{' '}
        <Code>npm test</Code>, <Code>yarn test</Code> and <Code>green-check.sh</Code>. It counts for
        the project of the session it ran in, and failed when the command ended in an error. The
        runner is looked for in the first line of the command, cut to 120 characters (the label the
        hub keeps), so a command with its runner further along is not counted as a test run.
      </>
    ),
    searchNoun: 'projects',
    columns: testColumns(
      (row) => (
        <Spark
          values={row.perBucket}
          barWidth={Math.max(
            2,
            Math.min(SPARK_MOST, Math.floor(SPARK_ROW / Math.max(1, row.perBucket.length))),
          )}
          label={sparkLabel(names, row.perBucket, formatTd, data.size)}
        />
      ),
      data.size,
    ),
    chips: testChips,
    sort: { key: 'tt_median', direction: 'desc' },
    rowKey: (row) => row.key,
    rowName: (row) => row.name,
    nameCell: (row) => mono(row.name),
    empty: 'No test ran in this range.',
  };
};

export const toolSpec: TabTableSpec<UsageToolRow> = {
  id: 'tools-tool',
  title: 'Per tool',
  sub: 'Every tool the agents called, by its name as the CLI knows it. The hub’s own tools start with mcp__hub__. Each call counts its own time in full, so calls that ran side by side add up here to more than Time in tools.',
  searchNoun: 'tools',
  columns: toolColumns,
  chips: toolChips,
  sort: { key: 'time_total', direction: 'desc' },
  rowKey: (row) => row.name,
  rowName: (row) => row.name,
  nameCell: (row) => mono(row.name),
  chip: (row) =>
    row.hub ? (
      <Badge size="sm" tone="neutral">
        Hub
      </Badge>
    ) : null,
  empty: 'No tool was called in this range.',
};

export const bashSpec: TabTableSpec<UsageBashRow> = {
  id: 'tools-bash',
  title: 'Bash commands',
  sub: 'Commands grouped by the program and its subcommand, with the command text of each group’s slowest call. Commands are stored as the hub labels them: the first line, secrets redacted, cut to 120 characters.',
  searchNoun: 'commands',
  columns: bashColumns,
  chips: [{ id: 'all', label: 'All' }],
  sort: { key: 'time_total', direction: 'desc' },
  rowKey: (row) => row.group,
  rowName: (row) => row.group,
  searchText: (row) => `${row.group} ${row.slowestLabel}`,
  nameCell: (row) => mono(row.group),
  empty: 'No Bash command ran in this range.',
};
