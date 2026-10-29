import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { parsePick, pickerSystemPrompt, ruleIndex } from '../modules/relevance/haikuPicker';

/*
 * What the Haiku picker does with what it sends and what comes back, without a model call (the
 * model itself is checked by the opt-in live eval, relevance-picker.live.ts). High tier: the
 * answer is untrusted model output that decides what is injected into an agent's conversation.
 */

const KNOWN = [3, 7, 11, 12, 20, 21, 30];

describe('an answer from the model', () => {
  // Bug caught: an answer that is not the JSON asked for taken as a pick (or crashing the call), an
  // id the agent does not have injected, a rule picked twice, more than 5 rules brought by one
  // message, or a well-formed answer lost because the model wrapped it in a fence or a sentence.
  test.each([
    ['garbage', 'I think the security rule', null],
    ['an empty answer', '', null],
    ['the wrong key', '{"rule":[3]}', null],
    ['a list that is not one', '{"rules":"3"}', null],
    ['a bare list', '[3, 7]', null],
    ['no picks', '{"rules":[]}', []],
    ['known ids', '{"rules":[7,3]}', [7, 3]],
    ['an id the agent does not have', '{"rules":[9999]}', []],
    ['unknown ids among known ones', '{"rules":[9999,3,-1,0]}', [3]],
    ['ids that are not whole numbers', '{"rules":["3",3.5,null,true,7]}', [7]],
    ['duplicate ids', '{"rules":[7,7,3,7]}', [7, 3]],
    ['more than five ids', '{"rules":[3,7,11,12,20,21,30]}', [3, 7, 11, 12, 20]],
    ['five ids after duplicates are dropped', '{"rules":[3,3,7,11,12,20,21]}', [3, 7, 11, 12, 20]],
    ['an answer inside prose', 'Sure. {"rules":[11]} These apply.', [11]],
    ['an answer in a code fence', '```json\n{"rules":[12]}\n```', [12]],
  ] as const)('%s', (_case, answer, expected) => {
    expect(parsePick(answer, KNOWN)).toEqual(expected === null ? null : [...expected]);
  });
});

describe('the rule index', () => {
  const rules = [
    { id: 12, name: 'Logging', description: 'Applies when adding log lines' },
    { id: 3, name: 'Security first', description: 'Applies when writing login code' },
    { id: 7, name: 'Tests', description: 'Applies when writing\ntests' },
  ];

  // Bug caught: the system prompt changing between calls for the same rules (rules in load order,
  // a timestamp), which re-writes the prompt cache on every message instead of reading it, or a
  // description's line break splitting one rule over two index lines.
  test('is the same bytes for the same rules in any order, one line per rule by id', () => {
    const reversed = [...rules].reverse();
    expect(pickerSystemPrompt(rules)).toBe(pickerSystemPrompt(reversed));
    expect(ruleIndex(rules)).toBe(
      [
        '[3] Security first: Applies when writing login code',
        '[7] Tests: Applies when writing tests',
        '[12] Logging: Applies when adding log lines',
      ].join('\n'),
    );
  });
});

describe('the picker folder', () => {
  // Low tier (housekeeping), asked for by the brief that fixed it. Bug caught: the picker's
  // hub-picker-* temp directory left behind by every hub start (one empty directory per restart),
  // including a stop by signal, where 'exit' alone never runs because the web server's own handler
  // takes 15 minutes to end the process. A real child process creates the folder and ends; nothing
  // is mocked.
  test.each([
    ['exits normally', ''],
    ['is sent SIGTERM', "process.kill(process.pid, 'SIGTERM'); await Bun.sleep(10_000);"],
  ] as const)(
    'removes the folder when the process %s',
    async (_how, ending) => {
      const module = join(import.meta.dir, '../modules/relevance/haikuPicker');
      const child = Bun.spawn(
        [
          process.execPath,
          '-e',
          `import { existsSync } from 'node:fs';
           import { pickerFolder } from ${JSON.stringify(module)};
           const path = pickerFolder();
           console.log(JSON.stringify({ path, sameAgain: pickerFolder() === path, existsWhileRunning: existsSync(path) }));
           ${ending}`,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const [out] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      const seen = JSON.parse(out) as {
        path: string;
        sameAgain: boolean;
        existsWhileRunning: boolean;
      };
      expect(seen).toMatchObject({ sameAgain: true, existsWhileRunning: true });
      expect(existsSync(seen.path)).toBe(false);
    },
    30_000,
  );
});
