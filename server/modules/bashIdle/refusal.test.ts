import { describe, expect, test } from 'bun:test';
import { isWaitLoop } from './refusal';

describe('the wait-loop check', () => {
  // High tier (a validator that refuses agents' commands). Bug caught: a loop that can hang for the
  // full 30 minutes passing (the cases that filled the hub's data), or a command that waits for
  // nothing being refused (a loop without sleep, a for loop, a commit message that mentions one).
  test.each<[string, string, boolean]>([
    ['until ! pgrep -f', 'until ! pgrep -f "bun test"; do sleep 5; done', true],
    [
      'until grep for a marker',
      'until grep -q "DONE" /tmp/job.log; do sleep 2; done; tail /tmp/job.log',
      true,
    ],
    ['while a file is missing', 'while [ ! -f /tmp/ready ]; do sleep 1; done', true],
    [
      'multi-line loop',
      'echo start\nuntil curl -fsS localhost:3000/health\ndo\n  sleep 1\ndone\necho up',
      true,
    ],
    ['sleep in the loop condition', 'while sleep 5; do check || break; done', true],
    ['a loop inside bash -c', "timeout 600 bash -c 'until test -e /tmp/x; do sleep 1; done'", true],
    ['a loop without sleep', 'while read line; do echo "$line"; done < input.txt', false],
    ['sleep without a loop', 'sleep 5 && echo done', false],
    [
      'a for loop with sleep',
      'for i in 1 2 3; do curl -s localhost && break; sleep 1; done',
      false,
    ],
    [
      'a heredoc body that describes a loop',
      "git commit -F - <<'EOF'\nfix: replace the until loop; do sleep 1; done\nEOF",
      false,
    ],
    [
      'a command after a heredoc is still looked at',
      'cat <<EOF\nhello\nEOF\nuntil test -e x; do sleep 1; done',
      true,
    ],
  ])('%s', (_name, command, expected) => {
    expect(isWaitLoop(command)).toBe(expected);
  });
});
