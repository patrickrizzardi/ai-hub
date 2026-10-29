import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Avatar } from '@/components/ui/Avatar';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { BulkBar, BulkCount } from '@/components/ui/BulkBar';
import { Button } from '@/components/ui/Button';
import type { CheckState } from '@/components/ui/Checkbox';
import { EditorFrame } from '@/components/ui/EditorFrame';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Kbd } from '@/components/ui/Kbd';
import { KeyValueList } from '@/components/ui/KeyValueList';
import { Menu } from '@/components/ui/Menu';
import { MixedValue } from '@/components/ui/MixedValue';
import { NoteTag } from '@/components/ui/NoteTag';
import { Panel, PanelHeader, Regions } from '@/components/ui/Panel';
import { RoleChip } from '@/components/ui/RoleChip';
import type { SaveStatus } from '@/components/ui/SaveState';
import { SaveState } from '@/components/ui/SaveState';
import { StatusDot } from '@/components/ui/StatusDot';
import { Switch } from '@/components/ui/Switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { BudgetBar, TokenSummary } from '@/components/ui/TokenSummary';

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

const Row = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex flex-wrap items-center gap-3">{children}</div>
);

const saveStates: ReadonlyArray<[SaveStatus, string | undefined]> = [
  ['saved', 'token count updated 2s ago'],
  ['saving', undefined],
  ['unsaved', undefined],
  ['staged', '4 changes'],
  ['error', 'the name is taken'],
];

/** Regions, panels and the editor shell, laid out the way a workspace page uses them. */
const FrameSection = (): ReactElement => (
  <Section title="Regions, panel and header, editor frame (head, tabs, body, foot)">
    <div className="h-[320px] overflow-hidden">
      <Regions columns="220px 1fr 220px">
        <Panel tone="rail" aria-label="Side list">
          <PanelHeader title="Sessions" action={<NoteTag tone="accent">2 live</NoteTag>} />
        </Panel>
        <Panel aria-label="Work area">
          <Tabs defaultValue="identity">
            <EditorFrame
              title="executor"
              subtitle="Executes one phase of an approved plan and reports back."
              status={<SaveState status="unsaved" />}
              tabs={
                <TabsList>
                  <TabsTrigger value="identity">Identity</TabsTrigger>
                  <TabsTrigger value="tools" count={8}>
                    Tools
                  </TabsTrigger>
                  <TabsTrigger value="rules" count={2} staged>
                    Rules
                  </TabsTrigger>
                </TabsList>
              }
              footNote="4 changes staged across 3 agents"
              footActions={
                <>
                  <Button variant="secondary">Discard</Button>
                  <Button>Review and save</Button>
                </>
              }
            >
              <InlineNotice boxed>
                The body fills what is left and never scrolls the page.
              </InlineNotice>
            </EditorFrame>
          </Tabs>
        </Panel>
        <Panel tone="rail" aria-label="Right column">
          <PanelHeader title="Prompt budget" subtitle="tokens before the first message" />
        </Panel>
      </Regions>
    </div>
  </Section>
);

const StatusSection = (): ReactElement => {
  const [on, setOn] = useState<CheckState>(true);
  const [half, setHalf] = useState<CheckState>('indeterminate');
  const [model, setModel] = useState<string | null>('sonnet');
  return (
    <Section title="Save state, status dots, avatar, breadcrumb, kbd, switch, mixed value">
      <Row>
        {saveStates.map(([status, detail]) => (
          <SaveState key={status} status={status} {...(detail === undefined ? {} : { detail })} />
        ))}
      </Row>
      <Row>
        <StatusDot status="ok" label="live" />
        <StatusDot status="ok" label="done" pulse={false} size="md" />
        <StatusDot status="warn" label="needs you" pulse size="md" />
        <StatusDot status="idle" label="idle" />
        <Avatar name="Grace Hopper" />
        <Avatar />
        <span className="text-small text-faint">
          <Kbd>Enter</Kbd> new line · <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> send
        </span>
      </Row>
      <Breadcrumb
        items={[
          { label: 'conductor', onSelect: () => undefined },
          { label: 'executor', onSelect: () => undefined },
          { label: 'recon' },
        ]}
        action={
          <>
            Open full <Icon name="chevron" size={14} />
          </>
        }
      />
      <div className="grid max-w-[420px] gap-1">
        <Switch
          checked={on}
          onCheckedChange={setOn}
          label="Bash"
          description="Shell commands inside the sandbox"
          figure="1.1k"
        />
        <Switch
          checked={half}
          onCheckedChange={setHalf}
          label="WebFetch"
          description="2 of 3 have it"
        />
        <Switch checked={false} onCheckedChange={() => undefined} label="Disabled" disabled />
      </div>
      <div className="max-w-[520px]">
        <MixedValue
          label="Default model"
          values={['opus', 'opus', 'sonnet']}
          options={['haiku', 'sonnet', 'opus', 'fable']}
          value={model}
          onValueChange={setModel}
        />
      </div>
    </Section>
  );
};

const TagsSection = (): ReactElement => {
  const [picked, setPicked] = useState(2);
  return (
    <Section title="Role chips, note tags, inline notices, bulk bar, menu, key-value list, token summary">
      <Row>
        <RoleChip name="engineering" onRemove={() => undefined} />
        <RoleChip
          name="platform"
          count="1/3"
          partial
          tip="Only on executor. Click to give it to all 3."
          onClick={() => undefined}
        />
        <RoleChip name="engineering 3/3" onRemove={() => undefined} />
        <RoleChip name="platform" size="sm" />
        <NoteTag tone="warn" tip="Taken off this agent only">
          excluded
        </NoteTag>
        <NoteTag tone="outline" tip="The platform role would attach this too">
          also platform
        </NoteTag>
        <NoteTag tone="accent">+ 2 agents</NoteTag>
      </Row>
      <InlineNotice
        tone="warn"
        tip="Shown before you add a role"
        actions={
          <>
            <Button size="sm" variant="secondary">
              Cancel
            </Button>
            <Button size="sm">Add leadership</Button>
          </>
        }
      >
        Adding <b>leadership</b> would attach this to <b>3 more agents</b> · +612 tokens each
      </InlineNotice>
      <InlineNotice>Type to filter or create · Enter picks the top match</InlineNotice>
      <InlineNotice tone="info">Ticks apply to all 3 selected agents</InlineNotice>
      <InlineNotice boxed>
        Each agent keeps its own definition. Open one agent to edit it.
      </InlineNotice>
      <div className="max-w-[300px] bg-rail py-2">
        <BulkBar
          selected={picked}
          total={6}
          staged={4}
          onSelectAll={() => setPicked(6)}
          onClear={() => setPicked(0)}
        />
        <div className="flex justify-end px-4">
          <BulkCount have={2} total={3} />
        </div>
      </div>
      <Row>
        <Menu
          aria-label="Roles"
          trigger={<Button variant="secondary">Open a menu</Button>}
          hint="Type to filter or create · Enter picks the top match"
          items={[
            {
              label: 'engineering',
              detail: '3 agents · 6 rules',
              checked: true,
              onSelect: () => undefined,
            },
            { label: 'design', detail: 'no agents · 3 rules', onSelect: () => undefined },
            {
              label: 'Create role “qa”',
              detail: 'new, on nothing yet',
              tone: 'create',
              onSelect: () => undefined,
            },
            { label: 'Delete role', tone: 'danger', onSelect: () => undefined },
          ]}
        />
      </Row>
      <div className="grid max-w-[300px] gap-4">
        <KeyValueList
          items={[
            { label: 'Token cost', value: '1.9k' },
            { label: 'Loads', value: 'on a matching file' },
            { label: 'Used by', value: '4 agents' },
          ]}
        />
        <TokenSummary>
          <b>8</b> attached · <b>4.6k</b> tokens
        </TokenSummary>
        <BudgetBar
          label="Prompt budget"
          parts={[
            { label: 'definition', tokens: 2100 },
            { label: 'tools', tokens: 3400 },
            { label: 'rules · always', tokens: 4800 },
            { label: 'rules · on glob', tokens: 2200 },
            { label: 'runbook headers', tokens: null },
          ]}
        />
      </div>
    </Section>
  );
};

/** Every atom the Library is assembled from, beyond the original set, in each of its states. */
export const LibraryAtomsSections = (): ReactElement => (
  <>
    <FrameSection />
    <StatusSection />
    <TagsSection />
  </>
);
