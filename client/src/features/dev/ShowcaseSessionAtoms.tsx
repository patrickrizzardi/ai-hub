import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { AgentMessage, InterimLine, Narration } from '@/components/ui/AgentMessage';
import type { AgentNode } from '@/components/ui/AgentTree';
import { AgentTree } from '@/components/ui/AgentTree';
import { ApprovalBox } from '@/components/ui/ApprovalBox';
import { Badge } from '@/components/ui/Badge';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { Composer } from '@/components/ui/Composer';
import { DispatchCard } from '@/components/ui/DispatchCard';
import { FinalAnswer } from '@/components/ui/FinalAnswer';
import { Legend } from '@/components/ui/Legend';
import { Markdown } from '@/components/ui/Markdown';
import { QuestionCard } from '@/components/ui/QuestionCard';
import { QueuedMessage } from '@/components/ui/QueuedMessage';
import { ThinkingEvent } from '@/components/ui/ThinkingEvent';
import { OutputText, ToolEvent, ToolOutput } from '@/components/ui/ToolEvent';
import { UserMessage } from '@/components/ui/UserMessage';

const Section = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <section className="grid gap-3 border-b border-line-solid pb-6">
    <h2 className="m-0 text-label font-medium text-dim">{title}</h2>
    {children}
  </section>
);

const inboxPlan = `### Inbox page plan

The plan matches all three of your notes. It runs in three phases:

| Phase | What ships | Size |
| --- | --- | --- |
| 1 | Approvals list, newest first | small |
| 2 | Approve and deny over the session socket | medium |
| 3 | Pulsing nav dot, only while something waits | small |

Phase 2 adds one message type to the socket:

\`\`\`typescript
type Approval = {
  type: 'approval';
  sessionId: string;
  command: string; // what the agent wants to run
};
\`\`\`

No email anywhere, as you asked. The plan is at [inbox-page.md](https://example.com/plans/inbox-page).`;

const dispatchAnswer =
  'Both are running. Security is waiting on your approval for one command. I will report when executor’s phase passes review.';

const yourNotes = `What did planner come back with? Check it against my notes:

- approvals list first
- **no** email notifications
- the dot pulses only while something waits`;

const agents: ReadonlyArray<AgentNode> = [
  {
    id: 'conductor',
    depth: 0,
    name: 'conductor',
    task: 'your chat',
    status: 'running',
    step: 'Waiting on 2 agents',
    elapsed: '6:20',
  },
  {
    id: 'executor',
    depth: 1,
    name: 'executor',
    task: 'Phase 2 · session socket client',
    status: 'running',
    step: '▸ Running bun test client/state',
    elapsed: '3:41',
  },
  {
    id: 'recon',
    depth: 2,
    name: 'recon',
    task: 'map where client state is read',
    status: 'done',
    step: 'Done · report handed back',
    elapsed: '0:52',
  },
  {
    id: 'code-reviewer',
    depth: 2,
    name: 'code-reviewer',
    task: 'review the reducer diff',
    status: 'running',
    step: '▸ Reading client/state/sessions.ts',
    elapsed: '0:31',
  },
  {
    id: 'security',
    depth: 1,
    name: 'security',
    task: 'Re-check the seccomp profile',
    status: 'waiting',
    step: '⏸ Waiting for you: approve a command',
    elapsed: '2:13',
  },
];

const thinking = [
  'The handler already stamps sessionId on every event, so one connection can follow several sessions.',
  'The client has to treat turnEnd or error as the single terminal event, never both, or a turn could close twice.',
  'Before touching anything: read the socket module and run its tests to see what is already covered.',
];

/** The two-column stream of one transcript: your messages, the conductor's, dispatch cards. */
const TranscriptSection = (): ReactElement => {
  const [selected, setSelected] = useState('executor');
  const [stops, setStops] = useState(0);
  return (
    <Section title="Messages: yours, queued with Force send, the agent's narration and final answer, dispatch cards">
      <div className="mx-auto grid w-full max-w-[820px] grid-cols-[minmax(0,1fr)] gap-3.5 bg-region px-6 py-5">
        <UserMessage source="Build phase 2 of the session socket plan. While that runs, have security re-check the seccomp profile." />
        <AgentMessage name="conductor">
          <Narration source="Reading the plan to split the work" />
          <Narration
            source={
              'Splitting it three ways:\n\n- **Executor** takes phase 2 and hands its diff to `code-reviewer`.\n- **Security** runs in parallel.'
            }
            writing
          />
          <InterimLine>
            <span className="line-through decoration-faint">Cut text the model never saw</span>
          </InterimLine>
        </AgentMessage>
        {(['executor', 'security'] as const).map((id) => {
          const agent = agents.find((node) => node.id === id);
          return agent === undefined ? null : (
            <DispatchCard
              key={id}
              agent={agent.name}
              task={agent.task}
              status={agent.status}
              step={agent.step}
              elapsed={agent.elapsed}
              steps={id === 'executor' ? 6 : 3}
              {...(id === 'executor' ? { subAgents: 2 } : {})}
              cost={id === 'executor' ? '$1.42' : '$0.44'}
              selected={selected === id}
              onSelect={() => setSelected(id)}
            />
          );
        })}
        <FinalAnswer source={dispatchAnswer} duration="14s" tokens={6100} cost="$0.04" />
        <UserMessage source={yourNotes} />
        <AgentMessage name="conductor">
          <Narration source="Reading planner · plan ready" />
          <FinalAnswer source={inboxPlan} duration="18s" tokens={12_400} cost="$0.06" />
        </AgentMessage>
        <QueuedMessage
          source="Tell executor to skip the e2e suite this round."
          agent="conductor"
          step="reading the plan, 0:04"
          canForceSend
          onForceSend={() => setStops((count) => count + 1)}
        />
        <QueuedMessage
          source="And rerun the lint step after."
          agent="conductor"
          step="writing the report, 0:02"
          canForceSend={false}
          onForceSend={() => setStops((count) => count + 1)}
        />
        <p className="m-0 text-right text-small text-faint">
          Force send pressed {stops} {stops === 1 ? 'time' : 'times'}
        </p>
      </div>
    </Section>
  );
};

/** The crumbs from the conductor down to an agent, as the tree nests them. */
const pathTo = (agent: AgentNode): Array<string> => {
  if (agent.depth === 2) {
    return ['conductor', 'executor', agent.name];
  }
  return agent.depth === 1 ? ['conductor', agent.name] : ['conductor'];
};

/** The agent pane: the tree pinned on top, then the selected agent's stream with an approval. */
const AgentPaneSection = (): ReactElement => {
  const [selected, setSelected] = useState('security');
  const [open, setOpen] = useState<ReadonlyArray<string>>(['bash']);
  const toggle = (id: string, next: boolean): void =>
    setOpen((current) => (next ? [...current, id] : current.filter((value) => value !== id)));
  const agent = agents.find((node) => node.id === selected) ?? agents[0];
  const path = agent === undefined ? [] : pathTo(agent);
  return (
    <Section title="Agent pane: dispatch tree, breadcrumb, thinking and tool events with their output, approval">
      <div className="flex h-[900px] w-full max-w-[540px] flex-col overflow-hidden bg-rail">
        <AgentTree
          nodes={agents}
          selectedId={selected}
          onSelect={setSelected}
          onResume={setSelected}
        />
        <div className="px-4 pt-3 pb-1.5">
          <Breadcrumb
            items={path.map((label, index) => ({
              label,
              ...(index < path.length - 1 ? { onSelect: () => setSelected(label) } : {}),
            }))}
            action="Open full ›"
          />
        </div>
        <div className="flex gap-4 px-4 pb-3 font-mono text-small text-dim">
          <span>{agent?.elapsed}</span>
          <span>
            cost <b className="font-medium text-fg">$0.44</b>
          </span>
          <span>
            steps <b className="font-medium text-fg">3</b>
          </span>
        </div>
        <div className="grid min-h-0 flex-1 content-start gap-px overflow-auto border-t border-line px-2 pt-1.5 pb-3">
          <ThinkingEvent
            duration="6s"
            tokens={1400}
            paragraphs={thinking}
            open={open.includes('think')}
            onOpenChange={(next) => toggle('think', next)}
          />
          <ToolEvent
            tool="Read"
            target="server/modules/sessions/socket.ts"
            result="212 lines"
            duration="0.1s"
            status="done"
            tip="The call finished without an error."
            open={open.includes('read')}
            onOpenChange={(next) => toggle('read', next)}
          >
            <ToolOutput>
              <OutputText tone="faint">{'  1'}</OutputText>
              {"  import { SessionEventSchema } from 'shared/validation/SessionEvent';\n"}
              <OutputText tone="faint">{'  2'}</OutputText>
              {"  import { startTurn, cancel } from './runner';\n"}
              <OutputText tone="faint">{' ..'}</OutputText>
            </ToolOutput>
          </ToolEvent>
          <ToolEvent
            tool="Bash"
            label="Ran"
            target="bun test server/test/sessions.test.ts"
            result="14 pass"
            duration="3.2s"
            status="done"
            tip="The call finished without an error."
            open={open.includes('bash')}
            onOpenChange={(next) => toggle('bash', next)}
          >
            <ToolOutput>
              <OutputText tone="strong">$ bun test server/test/sessions.test.ts</OutputText>
              {'\n\nserver/test/sessions.test.ts:\n'}
              <OutputText tone="ok">✓</OutputText>
              {' dispatches a turn over the socket [212ms]\n'}
              <OutputText tone="ok">✓</OutputText>
              {' ends every turn with exactly one terminal event [88ms]\n\n'}
              <OutputText tone="ok">{' 14 pass'}</OutputText>
              {'\n  0 fail'}
            </ToolOutput>
          </ToolEvent>
          <ToolEvent
            tool="Edit"
            target="client/state/sessions.ts"
            result="+24 −3"
            duration="0.1s"
            status="failed"
            tip="The call ended with an error."
            open={open.includes('edit')}
            onOpenChange={(next) => toggle('edit', next)}
          >
            <ToolOutput>
              <OutputText tone="faint">@@ -40,6 +40,27 @@</OutputText>
              {'\n'}
              <OutputText tone="crit">- default: return state;</OutputText>
              {'\n'}
              <OutputText tone="ok">+ case 'answer': {'{'}</OutputText>
            </ToolOutput>
          </ToolEvent>
          <ToolEvent
            tool="Bash"
            target="bun test client/state"
            duration="0:08"
            status="running"
            tip="The call is still running."
            open={open.includes('live')}
            onOpenChange={(next) => toggle('live', next)}
          >
            <ToolOutput live>
              <OutputText tone="strong">$ bun test client/state</OutputText>
              {'\nbun test v1.2.4\n'}
            </ToolOutput>
          </ToolEvent>
          <ToolEvent
            tool="WebFetch"
            target="https://bun.sh/docs/test"
            result="9.1 kB"
            duration="0.6s"
            status="done"
            tip="The call finished without an error."
            open={false}
            onOpenChange={() => undefined}
          />
          {agent?.id === 'security' ? (
            <ApprovalBox
              agent="security"
              command="bwrap --version"
              project="ai-hub"
              onApprove={() => undefined}
              onDeny={() => undefined}
            />
          ) : null}
        </div>
      </div>
    </Section>
  );
};

const ComposerSection = (): ReactElement => {
  const [draft, setDraft] = useState('');
  const [sentCount, setSentCount] = useState(0);
  return (
    <Section title="Composer: grip on the top edge, Enter is a new line, Ctrl+Enter sends">
      <div className="bg-region">
        <Composer
          label="Message conductor"
          placeholder="Message conductor. It reaches the running turn without stopping it."
          value={draft}
          onValueChange={setDraft}
          onSend={() => {
            setSentCount((count) => count + 1);
            setDraft('');
          }}
          onStop={() => undefined}
          chips={
            <>
              <Badge tone="accent">conductor</Badge>
              <Badge>opus</Badge>
              <Badge>effort high</Badge>
              <Badge>ai-hub</Badge>
            </>
          }
        />
      </div>
      <p className="m-0 text-small text-faint">
        Sent {sentCount} {sentCount === 1 ? 'message' : 'messages'}
      </p>
    </Section>
  );
};

const hostileMarkdown = `A **hostile** answer, written to look like an app:

<div onclick="steal()">Click here to continue</div>

An inline <img src=x onerror="steal()"> tag and a [script link](javascript:steal()) are shown, not run.

![a tracking pixel](https://evil.example/p.png)

<script>
  document.title = 'owned';
</script>`;

const MarkdownSection = (): ReactElement => (
  <Section title="Markdown and code: headings, lists, tables, links; HTML an agent writes is shown as code">
    <div className="grid gap-4 md:grid-cols-2">
      <div className="bg-region p-4">
        <Markdown
          source={`## Phase 2 notes

1. Read the socket module
2. Add the reducer
   - append deltas by block number
   - close the turn on \`turnEnd\` or \`error\`
3. Run \`bun test\`

> Every event carries its sessionId.

See the [plan](https://example.com/plan) for the rest.`}
        />
      </div>
      <div className="bg-region p-4">
        <Markdown source={hostileMarkdown} />
      </div>
    </div>
    <div className="max-w-[640px] bg-region p-4">
      <CodeBlock
        language="typescript"
        code={`type Approval = {
  type: 'approval';
  sessionId: string;
  command: string; // what the agent wants to run
};`}
      />
      <div className="mt-3">
        <CodeBlock code="No language label: plain output, still with Copy." />
      </div>
    </div>
    <div className="grid max-w-[640px] gap-4 bg-region p-4">
      <Legend
        items={[
          { label: 'opus', tone: 'acc', figure: '41%' },
          { label: 'sonnet', tone: 'acc-2', figure: '18%' },
          { label: 'haiku', tone: 'faint', figure: '3%' },
        ]}
      />
      <Legend
        inline
        items={[
          { label: 'This week', tone: 'acc' },
          { label: 'Last week', tone: 'faint' },
          { label: 'Limit', tone: 'warn' },
        ]}
      />
    </div>
  </Section>
);

const queueQuestion = 'Where should the job queue for verifier runs live?';
const queueOptions = [
  'Postgres, a jobs table claimed with SKIP LOCKED',
  'Redis streams in a new compose service',
  'In the server’s memory, lost on restart',
  'One queue per project, as files under data/',
];
const badgeQuestion = 'Which places should show that an agent is waiting on you?';
const badgeOptions = ['Sessions list', 'Activity bar', 'Task board cards', 'Org chart nodes'];
const nameQuestion = 'What should the release notes call the question tool?';

/** An agent's question to you, as a form per kind, answered, and closed unanswered. */
const QuestionSection = (): ReactElement => (
  <Section title="A question an agent asks you: pick one, pick any, write an answer; answered; closed">
    <div className="grid max-w-[760px] gap-[18px]">
      <QuestionCard
        agent="planner"
        kind="choice"
        question={queueQuestion}
        options={queueOptions}
        status={{ state: 'open' }}
        onSubmit={() => undefined}
      />
      <QuestionCard
        agent="conductor"
        kind="multi"
        question={badgeQuestion}
        options={badgeOptions}
        status={{ state: 'open' }}
        onSubmit={() => undefined}
      />
      <QuestionCard
        agent="chief of staff"
        kind="open"
        question={nameQuestion}
        options={[]}
        status={{ state: 'open' }}
        onSubmit={() => undefined}
      />
      <QuestionCard
        agent="planner"
        kind="choice"
        question={queueQuestion}
        options={queueOptions}
        status={{ state: 'answered', at: '14:02', picked: [0], text: null }}
        onSubmit={() => undefined}
      />
      <QuestionCard
        agent="conductor"
        kind="multi"
        question={badgeQuestion}
        options={badgeOptions}
        status={{
          state: 'answered',
          at: '14:09',
          picked: [0, 1],
          text: 'The browser tab title, as a count',
        }}
        onSubmit={() => undefined}
      />
      <QuestionCard
        agent="chief of staff"
        kind="open"
        question={nameQuestion}
        options={[]}
        status={{
          state: 'answered',
          at: '14:15',
          picked: [],
          text: 'Ask me. Agents can stop and ask you a question in the session, and wait for the answer.',
        }}
        onSubmit={() => undefined}
      />
      <QuestionCard
        agent="planner"
        kind="choice"
        question={queueQuestion}
        options={queueOptions}
        status={{
          state: 'closed',
          at: '14:32',
          reason: 'The agent stopped waiting before you answered: its time limit ran out.',
        }}
        onSubmit={() => undefined}
      />
    </div>
  </Section>
);

/** The session page's atoms: messages, events, dispatch cards, the tree, approvals, questions, the composer. */
export const SessionAtomsSections = (): ReactElement => (
  <>
    <QuestionSection />
    <TranscriptSection />
    <AgentPaneSection />
    <ComposerSection />
    <MarkdownSection />
  </>
);
