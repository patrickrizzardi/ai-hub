import { describe, expect, test } from 'bun:test';
import type { HubOps, ToolText } from '../modules/claude/tools/contract';
import { servicesStartTool, servicesStatusTool } from '../modules/claude/tools/services';
import type { ServiceEntry, StartResult } from '../modules/services/projectTools';

/*
 * What services_start and services_status say for an outcome the services module can hand them
 * (claude/tools/services.ts), called through the tool's own handler with the result written out. The
 * outcomes that need a daemon and a database are in services-tools.test.ts; these are the ones a real
 * run reaches only by a race (the owner's Stop or a detach while the call waits). High tier, as the
 * answer is what an agent acts on: an outcome headlined as success when it is not sends the agent on
 * against a database that is not there.
 */

const entry = (over: Partial<ServiceEntry> = {}): ServiceEntry => ({
  service: 'postgres',
  label: 'Postgres',
  version: '18',
  scope: 'project',
  state: 'running',
  startFailure: null,
  databases: ['shop'],
  variables: [],
  notes: [],
  attachmentFailure: null,
  sessionsHolding: 1,
  heldByThisSession: true,
  problem: null,
  ...over,
});

const project = { id: 1, name: 'Shop' };

const started = async (result: Partial<StartResult>): Promise<{ text: string; error: boolean }> => {
  const ops = {
    services: {
      start: async () => ({ project, entries: [], cutOff: false, removed: [], ...result }),
    },
  } as unknown as HubOps;
  const answer = (await servicesStartTool(ops).handler({ service: undefined }, {})) as ToolText;
  return {
    text: answer.content.map(({ text }) => text).join('\n'),
    error: answer.isError === true,
  };
};

interface Row {
  name: string;
  result: Partial<StartResult>;
  error: boolean;
  first: string;
}

describe('what services_start says', () => {
  // Bug caught, one per row: an outcome headlined "running." or "stopped." with no error when the
  // instance could not be checked, was stopped while the call ran, or whose attachment is not
  // usable; a cut-off start made an error (it is not one); the removal of every attachment during
  // the wait answered as "no service attached".
  test.each<Row>([
    {
      name: 'a running instance the daemon could not be asked about',
      result: { entries: [entry({ problem: 'The services daemon did not answer.' })] },
      error: true,
      first: 'Postgres 18: could not be checked.',
    },
    {
      name: 'an instance stopped while the call ran',
      result: { entries: [entry({ state: 'stopped' })] },
      error: true,
      first: 'Postgres 18: stopped.',
    },
    {
      name: 'a start still going when the wait ran out',
      result: { entries: [entry({ state: 'starting' })], cutOff: true },
      error: false,
      first: 'Postgres 18: still starting.',
    },
    {
      name: 'a start that reads starting although the wait did not run out',
      result: { entries: [entry({ state: 'starting' })] },
      error: true,
      first: 'Postgres 18: still starting.',
    },
    {
      name: 'an attachment still broken when the wait ran out',
      result: {
        entries: [
          entry({
            attachmentFailure: {
              cause: 'the server refused the statement.',
              kind: 'provision',
              cure: 'services_start tries again.',
            },
          }),
        ],
        cutOff: true,
      },
      error: true,
      first: 'Postgres 18: running, but its attachment is not usable.',
    },
    {
      name: 'every attachment removed by the owner during the wait',
      result: { entries: [], removed: ['Postgres 18'] },
      error: false,
      first:
        'Postgres 18 was removed by the owner while this call ran, so there is nothing left to start.',
    },
    {
      name: 'one of two attachments removed during the wait',
      result: { entries: [entry()], removed: ['Dragonfly 1.34'] },
      error: false,
      first: 'Postgres 18: running.',
    },
  ])('$name', async ({ result, error, first }) => {
    const answer = await started(result);
    expect(answer.error).toBe(error);
    expect(answer.text.split('\n')[0]).toStartWith(first);
  });
});

describe('what services_status says', () => {
  // Bug caught: an attachment that gives the step no variable listed as "your environment: ." with
  // nothing after the colon.
  test('an attachment with no variable says so', async () => {
    const ops = {
      services: { status: async () => ({ project, entries: [entry()] }) },
    } as unknown as HubOps;
    const answer = (await servicesStatusTool(ops).handler({}, {})) as ToolText;
    const text = answer.content.map((part) => part.text).join('\n');
    expect(text).toContain('Variables: none');
    expect(text).not.toContain('environment: .');
  });
});
