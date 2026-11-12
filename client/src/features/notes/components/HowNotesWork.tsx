import type { ReactElement, ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon } from '@/components/ui/Icon';
import { inBackground } from '@/lib/background';

/**
 * The optional starter rule. It is shipped text an owner copies into his own Library, so it
 * assumes nothing about the rules he already has: no rule or role names, nothing org-specific.
 */
export const STARTER_RULE = `# Notes

- Write a note when you learn something a later session would otherwise have to find out again: a fact about a project, a command that works, a mistake to avoid. Do not write notes for task progress, or for anything the repository already documents.
- Before writing one, check your notes for one on the same thing, and update it instead of adding a second.
- Keep a note to yourself unless other agents need it. Share it with a role when every agent in that role does, and with every agent only when it holds for all of them.
- Tie it to the project it is about. Make it global only when it holds in every project.
- Make it always-on only when it must be in view from the first message; otherwise use relevance. Always-on titles and Read when lines cost every session, so keep them short.
- Write the Read when line as the situation in which to read it ("a test fails with connection refused"), not as a topic ("testing").
- When a note turns out wrong, correct it. When it no longer holds, archive it. Give anything tied to a date or a temporary state an expiry.`;

const Section = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div>
    <h3 className="m-0 mb-1.5 text-[14px] leading-[1.3] font-semibold text-fg">{title}</h3>
    {children}
  </div>
);

const text = 'm-0 text-body leading-[1.6] text-prose [&_b]:font-medium [&_b]:text-fg';
const list =
  'm-0 grid list-disc gap-1 pl-5 text-body leading-[1.6] text-prose [&_b]:font-medium [&_b]:text-fg';

const TriggerBox = ({
  tag,
  title,
  children,
  always = false,
}: {
  readonly tag: string;
  readonly title: string;
  readonly children: ReactNode;
  readonly always?: boolean;
}): ReactElement => (
  <div className="rounded-control border border-line bg-region px-3.5 py-3">
    <h3 className="m-0 mb-1.5 flex items-center gap-2 text-[14px] leading-[1.3] font-semibold text-fg">
      <span
        className={
          always
            ? 'rounded-chip bg-acc-soft px-1.5 py-[3px] text-micro leading-none font-medium text-acc'
            : 'rounded-chip px-1.5 py-[3px] text-micro leading-none font-medium text-dim ring-1 ring-line-solid ring-inset'
        }
      >
        {tag}
      </span>
      {title}
    </h3>
    <p className={text}>{children}</p>
  </div>
);

/**
 * How notes work (docs/mockups/notes.html): a plain explainer of what a note holds, who gets it,
 * Always against Relevance, the budget, and how notes are kept current; then the optional starter
 * rule in a copyable block, with Copy and Open Library.
 */
export const HowNotesWork = (): ReactElement => {
  const navigate = useNavigate();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="grid max-w-[860px] gap-[26px] px-6 pt-[22px] pb-12 max-[640px]:px-3.5 max-[640px]:pt-4 max-[640px]:pb-8">
        <div className="grid gap-2">
          <h2 className="m-0 text-[18px] leading-[1.3] font-semibold text-fg">How notes work</h2>
          <p className="m-0 max-w-[68ch] text-[16px] leading-[1.6] text-prose">
            A note is something an agent learned that it, or other agents, will need in a later
            session. Agents write notes with their notes tools while they work, and the hub hands
            each note to the sessions it is meant for. You can read, write, edit and archive every
            note here.
          </p>
        </div>
        <Section title="What a note holds">
          <ul className={list}>
            <li>
              <b>Title</b>: what to know, in one line (up to 80 characters).
            </li>
            <li>
              <b>Read when</b>: the situation in which to read it (up to 300 characters). This line
              is how the note gets found.
            </li>
            <li>
              <b>Body</b>: the detail, in markdown.
            </li>
          </ul>
        </Section>
        <Section title="Who gets it">
          <ul className={list}>
            <li>
              <b>Only this agent</b>: private to the agent that owns it.
            </li>
            <li>
              <b>A role</b>: every agent with that role, including agents given the role later.
            </li>
            <li>
              <b>Every agent.</b>
            </li>
          </ul>
          <p className={`${text} mt-1.5`}>
            Each note is also either <b>global</b> (every project) or tied to <b>one project</b>. A
            session gets the global notes plus those of the project it works in.
          </p>
        </Section>
        <div className="grid grid-cols-2 gap-3.5 max-[640px]:grid-cols-1">
          <TriggerBox always tag="Always" title="In view from the start">
            The title and Read when line go into every session the note reaches. The agent opens the
            body when the line matches what it is doing. These lines count against the always-on
            budget.
          </TriggerBox>
          <TriggerBox tag="Relevance" title="Sent when it applies">
            The whole note is sent along with a message that a model judges it applies to. It costs
            nothing until then and never counts against the budget.
          </TriggerBox>
        </div>
        <Section title="The always-on budget">
          <p className={text}>
            Each agent may carry up to a set number of tokens of always-on titles and Read when
            lines in one project. Set it on the Budget tab or in Settings › Agent notes (one
            setting, with per-project overrides on the Budget tab); Off means no budget. An agent at
            its budget can’t add another always-on note, but every note it already has still loads.
            Shared notes count in full for each agent that gets them, so an agent can go over
            without writing anything. Then the Budget tab shows it. Nothing is dropped when an agent
            is over.
          </p>
        </Section>
        <Section title="Keeping notes current">
          <ul className={list}>
            <li>
              A note is <b>confirmed</b> whenever an agent reads or updates it, or you edit it. A
              note no agent has confirmed for 90 days is marked, because it may no longer be true.
            </li>
            <li>
              A note with an <b>expiry</b> is archived on that day.
            </li>
            <li>
              <b>Archived</b> notes reach no session. They stay on this page and can be restored.
            </li>
            <li>
              When you save an edit to a note that changed after you opened it, you choose what to
              keep. Nothing you typed is lost.
            </li>
          </ul>
        </Section>
        <Section title="Optional: a starter rule">
          <p className={`${text} mb-2.5`}>
            Agents follow their own judgement about what to write. If you want them to follow the
            guidance below, add it to your Library as a rule that is always on, and give it the
            roles of the agents that should follow it. Edit it to suit you.
          </p>
          <div className="rounded-control border border-line-strong bg-region">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-2.5">
              <b className="flex-1 text-ui font-semibold text-fg">
                Notes: when and how to write them
              </b>
              <CopyButton text={STARTER_RULE} label="Copy the starter rule" icon />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => inBackground(Promise.resolve(navigate('/library')))}
              >
                <Icon name="external" size={13} />
                Open Library
              </Button>
            </div>
            <pre className="m-0 px-3.5 py-3 font-mono text-ui leading-[1.6] [overflow-wrap:anywhere] whitespace-pre-wrap text-prose">
              {STARTER_RULE}
            </pre>
          </div>
        </Section>
      </div>
    </div>
  );
};
