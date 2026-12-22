import { expect, test } from 'bun:test';

import { clockOfSeconds, shareRefusal } from './sharedMedia';
import type { ToolCall } from './tools';

const shareCall = (name: string, ok: boolean, output: string): ToolCall => ({
  id: 'call-1',
  name,
  label: 'share',
  startedAt: null,
  over: false,
  result: { ok, output, durationMs: 1_000 },
});

const refusals: ReadonlyArray<readonly [string, ToolCall, ReturnType<typeof shareRefusal>]> = [
  [
    'a file over its limit names the limit and says the agent was told',
    shareCall(
      'mcp__hub__share_file',
      false,
      'Share refused: full-walkthrough.mp4 · 412 MB. The limit is 50 MB.',
    ),
    { name: 'full-walkthrough.mp4', reason: '412 MB. The limit is 50 MB.', overLimit: true },
  ],
  [
    'a kind that can never be shared has no limit sentence',
    shareCall('mcp__hub__share_image', false, 'Share refused: setup.exe · EXE can’t be shared.'),
    { name: 'setup.exe', reason: 'EXE can’t be shared.', overLimit: false },
  ],
  ['a share that worked is no refusal', shareCall('mcp__hub__share_file', true, 'Shared.'), null],
  [
    'another tool’s failure is no refusal',
    shareCall('Bash', false, 'Share refused: a.zip · 30 MB. The limit is 20 MB.'),
    null,
  ],
  [
    'a failure with no name to show stays a plain tool row',
    shareCall('mcp__hub__share_file', false, 'Share refused: timed out'),
    null,
  ],
];

test.each(refusals)(
  'Medium: a refused share drawing nothing or the wrong name: %s',
  (_title, call, expected) => {
    expect(shareRefusal(call)).toEqual(expected);
  },
);

test('Low: a video length reading 0:60 or 1:5: a video’s length counts minutes and hours with two-digit seconds', () => {
  expect([0, 5, 42, 59.6, 65, 3599, 3600, 3725].map((seconds) => clockOfSeconds(seconds))).toEqual([
    '0:00',
    '0:05',
    '0:42',
    '1:00',
    '1:05',
    '59:59',
    '1:00:00',
    '1:02:05',
  ]);
});
