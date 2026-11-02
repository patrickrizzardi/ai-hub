import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { TopBar } from '@/app/TopBar';
import { Badge } from '@/components/ui/Badge';
import type { BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { ButtonVariant } from '@/components/ui/Button';
import type { CheckState } from '@/components/ui/Checkbox';
import { Checkbox } from '@/components/ui/Checkbox';
import { CollapsibleGroupHeader } from '@/components/ui/CollapsibleGroupHeader';
import { Combobox } from '@/components/ui/Combobox';
import { DenseHeaderRow, DenseList, DenseRow } from '@/components/ui/DenseRow';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field } from '@/components/ui/Field';
import { FilterChip } from '@/components/ui/FilterChip';
import { Icon } from '@/components/ui/Icon';
import { IconButton } from '@/components/ui/IconButton';
import { ListBox, ListItem } from '@/components/ui/ListItem';
import { StatusDot } from '@/components/ui/StatusDot';
import { Meter } from '@/components/ui/Meter';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { ChipInput } from '@/components/ui/ChipInput';
import { SearchBox } from '@/components/ui/SearchBox';
import { Select } from '@/components/ui/Select';
import { SortableTableHeader } from '@/components/ui/SortableTableHeader';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';

import { InboxAtomsSections } from './ShowcaseInboxAtoms';
import { LibraryAtomsSections } from './ShowcaseLibraryAtoms';
import { SessionAtomsSections } from './ShowcaseSessionAtoms';
import type { SortState } from '@/lib/sort';
import { sortRows } from '@/lib/sort';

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

const buttonVariants: ReadonlyArray<ButtonVariant> = [
  'primary',
  'secondary',
  'ghost',
  'danger',
  'warn',
  'warn-outline',
];
const badgeTones: ReadonlyArray<BadgeTone> = [
  'neutral',
  'accent',
  'teal',
  'ok',
  'warn',
  'crit',
  'outline',
];

const agentRows = [
  { id: 'executor', meta: 'opus · high', figure: '13.0k' },
  { id: 'recon', meta: 'sonnet · medium', figure: '3.9k' },
  { id: 'code-reviewer', meta: 'sonnet · high', figure: '5.1k' },
];

const sessionRows = [
  { id: 's1', title: 'Wire the library sidebar', fill: 62 },
  { id: 's2', title: 'Bulk edit review dialog', fill: 86 },
  { id: 's3', title: 'Role picker spike', fill: 18 },
];

/** ListItem in every state: single and multi-select, dimmed, and the context-fill edge. */
const SidebarRowsSection = (): ReactElement => {
  const [single, setSingle] = useState('executor');
  const [picked, setPicked] = useState<ReadonlyArray<string>>(['executor', 'recon']);
  const [segment, setSegment] = useState<'agents' | 'rules'>('agents');
  const [globs, setGlobs] = useState<Array<string>>(['**/*.test.ts']);
  return (
    <Section title="Sidebar rows (ListItem in a ListBox): selected, hover, multi-select, dimmed, context fill">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-4">
        <div className="grid gap-2 bg-rail py-2">
          <ListBox aria-label="Agents, single select">
            {agentRows.map((row) => (
              <ListItem
                key={row.id}
                title={row.id}
                meta={row.meta}
                trailing={row.figure}
                leading={
                  <StatusDot
                    status={row.id === 'executor' ? 'ok' : 'idle'}
                    label={row.id === 'executor' ? 'in a live session' : 'idle'}
                  />
                }
                selected={single === row.id}
                onSelect={() => setSingle(row.id)}
              />
            ))}
            <ListItem title="archived-agent" meta="dimmed: done or in the background" dimmed />
          </ListBox>
        </div>
        <div className="grid gap-2 bg-rail py-2">
          <ListBox aria-label="Agents, multi-select" multiselectable>
            {agentRows.map((row) => {
              const on = picked.includes(row.id);
              return (
                <ListItem
                  key={row.id}
                  title={row.id}
                  meta={row.meta}
                  trailing={row.figure}
                  checked={on}
                  selected={on}
                  onSelect={() =>
                    setPicked(on ? picked.filter((id) => id !== row.id) : [...picked, row.id])
                  }
                />
              );
            })}
          </ListBox>
        </div>
        <div className="grid gap-2 bg-rail py-2">
          <ListBox aria-label="Sessions, with context fill">
            {sessionRows.map((row, index) => (
              <ListItem
                key={row.id}
                title={row.title}
                meta="executor · ai-hub"
                trailing="4m"
                footer={`${row.fill}% · ${row.fill * 2}k / 200k`}
                progress={row.fill}
                selected={index === 0}
              />
            ))}
          </ListBox>
        </div>
      </div>
      <Row>
        <SegmentedControl
          aria-label="Section"
          segments={[
            { value: 'agents', label: 'Agents 6' },
            { value: 'rules', label: 'Rules 14', tip: 'Segments can carry a tooltip' },
          ]}
          value={segment}
          onValueChange={setSegment}
        />
        <SegmentedControl
          aria-label="Staged model"
          staged
          segments={[
            { value: 'keep', label: 'Keep' },
            { value: 'sonnet', label: 'sonnet' },
          ]}
          value="sonnet"
          onValueChange={() => undefined}
        />
        <ChipInput
          aria-label="Glob patterns"
          values={globs}
          onValuesChange={setGlobs}
          placeholder="Add a pattern, Enter to keep it"
          className="max-w-[420px]"
        />
      </Row>
    </Section>
  );
};

const ButtonsSection = (): ReactElement => (
  <Section title="Buttons">
    {(['md', 'sm'] as const).map((size) => (
      <Row key={size}>
        {buttonVariants.map((variant) => (
          <Button key={variant} variant={variant} size={size}>
            {variant === 'warn-outline' ? 'Force send' : `Button ${variant}`}
          </Button>
        ))}
        <Button size={size} disabled>
          Disabled
        </Button>
        <Button variant="secondary" size={size} iconOnly aria-label="Add">
          <Icon name="plus" size={16} />
        </Button>
        <Button variant="primary" size={size} iconOnly aria-label="Search">
          <Icon name="search" size={16} />
        </Button>
      </Row>
    ))}
    <Row>
      <IconButton aria-label="Chat">
        <Icon name="chat" size={15} />
      </IconButton>
      <IconButton aria-label="Chat open" active>
        <Icon name="chat" size={15} />
      </IconButton>
    </Row>
  </Section>
);

const FieldsSection = (): ReactElement => {
  const [role, setRole] = useState<string | undefined>('opus');
  const [roles, setRoles] = useState(['reviewer', 'executor', 'planner']);
  const [picked, setPicked] = useState<Array<string>>(['executor']);
  const [query, setQuery] = useState('');
  return (
    <Section title="Fields">
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name">{(id) => <TextInput id={id} defaultValue="executor" />}</Field>
        <Field label="Name, empty">
          {(id) => <TextInput id={id} placeholder="Short and lowercase" />}
        </Field>
        <Field label="Model">
          {(id) => (
            <Select
              id={id}
              value={role}
              onValueChange={setRole}
              options={[
                { value: 'opus', label: 'Opus' },
                { value: 'sonnet', label: 'Sonnet' },
                { value: 'haiku', label: 'Haiku' },
              ]}
            />
          )}
        </Field>
        <Field label="Search">
          {() => (
            <SearchBox
              aria-label="Search the showcase"
              value={query}
              onValueChange={setQuery}
              placeholder="Search rules"
            />
          )}
        </Field>
        <Field label="Roles (pick or create)">
          {(id) => (
            <Combobox
              id={id}
              aria-label="Roles"
              placeholder="Add a role"
              options={roles.map((name) => ({ value: name, label: name, detail: '3 agents' }))}
              selected={picked}
              onSelect={(value) =>
                setPicked((current) =>
                  current.includes(value)
                    ? current.filter((v) => v !== value)
                    : [...current, value],
                )
              }
              onCreate={(name) => {
                setRoles((current) => [...current, name]);
                setPicked((current) => [...current, name]);
              }}
              hint="Pick an existing role or type a new name"
            />
          )}
        </Field>
        <Field label="Definition">
          {(id) => (
            <TextArea
              id={id}
              prose
              minHeight={96}
              defaultValue="You are the executor. Take one phase of the plan and do exactly that."
            />
          )}
        </Field>
      </div>
    </Section>
  );
};

const ControlsSection = (): ReactElement => {
  const [checked, setChecked] = useState<CheckState>('indeterminate');
  const [pressed, setPressed] = useState(true);
  const [tab, setTab] = useState('rules');
  return (
    <Section title="Checkbox, chips, badges, tabs, tooltip">
      <Row>
        <Checkbox aria-label="Unticked" checked={false} />
        <Checkbox aria-label="Ticked" checked />
        <Checkbox aria-label="Half-ticked" checked="indeterminate" />
        <label className="flex items-center gap-2 text-ui text-dim">
          <Checkbox aria-label="Interactive" checked={checked} onCheckedChange={setChecked} />
          Click me (half to all)
        </label>
        <Tooltip content="Roles link rules and runbooks to agents.">
          <Button variant="secondary" size="sm">
            Hover for a tooltip
          </Button>
        </Tooltip>
      </Row>
      <Row>
        <FilterChip pressed={pressed} onPressedChange={setPressed} count={14}>
          Built-in
        </FilterChip>
        <FilterChip
          pressed={false}
          onPressedChange={setPressed}
          count={3}
          tip="Custom tools you wrote"
        >
          Custom
        </FilterChip>
      </Row>
      <Row>
        {badgeTones.map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
        <Badge tone="accent" mono size="sm">
          ALWAYS
        </Badge>
        <Badge tone="warn" size="sm">
          excluded
        </Badge>
        <Badge tone="outline" size="sm">
          also reviewer
        </Badge>
      </Row>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="identity">Identity</TabsTrigger>
          <TabsTrigger value="rules" count={2} staged>
            Rules
          </TabsTrigger>
          <TabsTrigger value="runbooks" count={7}>
            Runbooks
          </TabsTrigger>
        </TabsList>
        <TabsContent value="identity" className="pt-3 text-ui text-dim">
          Identity tab
        </TabsContent>
        <TabsContent value="rules" className="pt-3 text-ui text-dim">
          Rules tab, two changes staged
        </TabsContent>
        <TabsContent value="runbooks" className="pt-3 text-ui text-dim">
          Runbooks tab
        </TabsContent>
      </Tabs>
    </Section>
  );
};

interface DemoTool {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly tokens: number;
}

const tools: ReadonlyArray<DemoTool> = [
  { id: 'read', name: 'Read', kind: 'File access', tokens: 980 },
  { id: 'edit', name: 'Edit', kind: 'File access', tokens: 1900 },
  { id: 'bash', name: 'Bash', kind: 'Shell', tokens: 2400 },
  { id: 'grep', name: 'Grep', kind: 'File access', tokens: 760 },
];
const columns = '16px minmax(120px,1.1fr) 120px 60px';

const ListSection = (): ReactElement => {
  const [sort, setSort] = useState<SortState | null>({ key: 'tokens', direction: 'desc' });
  const [attached, setAttached] = useState<ReadonlyArray<string>>(['read', 'edit']);
  const [selectedId, setSelectedId] = useState<string | null>('edit');
  const [open, setOpen] = useState(true);
  const rows =
    sort === null
      ? tools
      : sortRows(
          tools,
          (tool) => (sort.key === 'tokens' ? tool.tokens : tool.name),
          sort.key === 'tokens' ? 'number' : 'text',
          sort.direction,
        );
  const allAttached = attached.length === tools.length;
  const groupState: CheckState = allAttached || (attached.length === 0 ? false : 'indeterminate');
  return (
    <Section title="Dense list: group header, sortable columns, 36px rows (checkbox attaches, click opens)">
      <div className="max-w-[640px] bg-region">
        <DenseList label="Tools">
          <DenseHeaderRow columns={columns}>
            <span />
            <SortableTableHeader
              label="Name"
              sortKey="name"
              kind="text"
              sort={sort}
              onSortChange={setSort}
            />
            <span>Kind</span>
            <SortableTableHeader
              label="Tokens"
              sortKey="tokens"
              kind="number"
              sort={sort}
              onSortChange={setSort}
              align="end"
            />
          </DenseHeaderRow>
          <CollapsibleGroupHeader
            label="Built-in"
            source="built-in"
            open={open}
            onOpenChange={setOpen}
            checked={groupState}
            onCheckedChange={(next) => setAttached(next ? tools.map((t) => t.id) : [])}
            count={`${attached.length} of ${tools.length} attached`}
            total="5.0k"
          />
          {open
            ? rows.map((tool) => (
                <DenseRow
                  key={tool.id}
                  columns={columns}
                  checked={attached.includes(tool.id)}
                  checkboxLabel={`Attach ${tool.name}`}
                  onCheckedChange={(next) =>
                    setAttached((current) =>
                      next ? [...current, tool.id] : current.filter((id) => id !== tool.id),
                    )
                  }
                  selected={selectedId === tool.id}
                  onSelect={() => setSelectedId(tool.id)}
                  staged={tool.id === 'bash'}
                >
                  <span className={selectedId === tool.id ? 'font-medium text-fg' : 'text-dim'}>
                    {tool.name}
                  </span>
                  <span className="text-label text-faint">{tool.kind}</span>
                  <span className="text-right font-mono text-small text-dim">{tool.tokens}</span>
                </DenseRow>
              ))
            : null}
        </DenseList>
      </div>
    </Section>
  );
};

const FeedbackSection = (): ReactElement => {
  const [dialogOpen, setDialogOpen] = useState(false);
  return (
    <Section title="Meters, spinner, empty state, dialog">
      <Row>
        <Meter className="w-[150px]" label="Context" value={62} detail="executor · 124k of 200k" />
        <Meter className="w-[150px]" label="5-hour" value={79} detail="resets in 2h 14m" />
        <Meter className="w-[150px]" label="Weekly" value={80} detail="resets in 4d" />
        <Meter className="w-[150px]" label="Spend" value={96} />
        <Spinner />
        <Spinner size={28} label="Saving" />
      </Row>
      <div className="max-w-[640px] bg-bg">
        <EmptyState
          icon={<Icon name="library" size={28} />}
          title="No rules yet"
          description="Rules tell agents how to work. Create the first one and attach it to an agent."
          action={<Button size="sm">Create rule</Button>}
        />
      </div>
      <Row>
        <Button variant="secondary" onClick={() => setDialogOpen(true)}>
          Open dialog
        </Button>
      </Row>
      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title="Review and save"
        description="What each selected agent gains, loses or changes."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button onClick={() => setDialogOpen(false)}>Save changes</Button>
          </>
        }
      >
        <p className="m-0 text-ui leading-normal text-dim">
          Three agents change. Nothing is written until you save.
        </p>
      </Dialog>
    </Section>
  );
};

/** Every atom in its states, for checking the build against docs/mockups/hub-draft-4.html. Dev only. */
export const ShowcasePage = (): ReactElement => (
  <div className="grid grid-cols-[minmax(0,1fr)] gap-6 p-6">
    <header>
      <h1 className="m-0 text-title leading-tight font-semibold">UI atoms</h1>
      <p className="m-0 text-ui text-dim">
        Development only. Every component in src/components/ui, in its states.
      </p>
    </header>
    <section className="grid gap-3 border-b border-line-solid pb-6">
      <h2 className="m-0 text-label font-medium text-dim">Top bar</h2>
      <div className="@container overflow-hidden">
        <div className="h-[52px]">
          <TopBar
            chatOpen
            meters={
              <>
                <Meter
                  className="w-[150px] @max-[1560px]:w-[116px]"
                  label="Context"
                  value={62}
                  detail="executor · 124k of 200k"
                />
                <Meter
                  className="w-[150px] @max-[1560px]:w-[116px]"
                  label="5-hour"
                  value={47}
                  detail="resets in 2h 14m"
                />
                <Meter
                  className="w-[150px] @max-[1560px]:w-[116px]"
                  label="Weekly"
                  value={33}
                  detail="resets in 4d"
                />
              </>
            }
          />
        </div>
      </div>
    </section>
    <ButtonsSection />
    <FieldsSection />
    <ControlsSection />
    <ListSection />
    <SidebarRowsSection />
    <LibraryAtomsSections />
    <SessionAtomsSections />
    <InboxAtomsSections />
    <FeedbackSection />
  </div>
);
