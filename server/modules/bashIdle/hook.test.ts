import { describe, expect, test } from 'bun:test';
import { bashIdleHook, decideBashCall, GUARD_LINE } from './hook';
import { WAIT_LOOP_REFUSAL } from './refusal';

describe('the Bash pre-call hook', () => {
  // Medium tier. Bug caught: a normal command changed beyond the one guard line in front of it
  // (its text, its other tool input), a wait loop let through, a background call guarded (the guard
  // would return and kill a task the agent chose to leave running), or a malformed call crashing
  // the hook instead of being left to the CLI.
  test('a normal command keeps its text and other input, with the guard line in front', () => {
    const output = decideBashCall({
      command: 'cd sub && make test',
      description: 'run tests',
      timeout: 5000,
    });
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: {
          command: `${GUARD_LINE}\ncd sub && make test`,
          description: 'run tests',
          timeout: 5000,
        },
      },
    });
  });

  test('a wait loop is denied with the pointer to hub-wait, and not rewritten', () => {
    const output = decideBashCall({ command: 'until ! pgrep -f "bun test"; do sleep 5; done' });
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: WAIT_LOOP_REFUSAL,
      },
    });
    for (const pointer of ['hub-wait --pid', 'hub-wait --log', 'hub-wait --until']) {
      expect(WAIT_LOOP_REFUSAL).toContain(pointer);
    }
  });

  test.each<[string, unknown]>([
    [
      'a background call',
      { command: 'until test -e x; do sleep 1; done', run_in_background: true },
    ],
    ['input with no command', { description: 'x' }],
    ['input that is not an object', 'ls'],
    ['no input', null],
  ])('%s is left as it is', (_name, toolInput) => {
    expect(decideBashCall(toolInput)).toEqual({});
  });

  test('only a Bash call is touched', async () => {
    const call = (toolName: string) =>
      bashIdleHook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: toolName,
          tool_input: { command: 'ls' },
          tool_use_id: 'toolu_test',
          session_id: 'session',
          transcript_path: '',
          cwd: '/',
        },
        'toolu_test',
        { signal: new AbortController().signal },
      );
    expect(await call('Read')).toEqual({});
    expect(await call('Bash')).not.toEqual({});
  });
});
