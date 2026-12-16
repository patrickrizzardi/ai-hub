import { describe, expect, test } from 'bun:test';

import { isToolOn } from './hubTools';

const noHeldTools = new Map();

describe('isToolOn for ci_logs', () => {
  test.each([['mcp__hub__ci_runs'], ['mcp__hub__pr_checks']])(
    'is on for an agent without a coding tool whose list names %s',
    (ciTool) => {
      expect(isToolOn('mcp__hub__ci_logs', [ciTool], [], noHeldTools)).toBe(true);
    },
  );

  test('stays off for an agent that names neither CI tool and has no coding tool', () => {
    expect(isToolOn('mcp__hub__ci_logs', ['mcp__hub__read_task'], [], noHeldTools)).toBe(false);
  });

  test.each([['mcp__hub__watch_run'], ['mcp__hub__wait_for_run']])(
    'Medium: an agent with ci_runs not given %s: is on for it',
    (runTool) => {
      expect(isToolOn(runTool, ['mcp__hub__ci_runs'], [], noHeldTools)).toBe(true);
    },
  );

  test('does not turn other tools on', () => {
    expect(isToolOn('mcp__hub__ci_rerun_failed', ['mcp__hub__ci_runs'], [], noHeldTools)).toBe(
      false,
    );
  });
});
