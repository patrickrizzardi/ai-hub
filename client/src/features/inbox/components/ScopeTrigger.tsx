import type { RuleChangeFields } from '@shared/validation/LibraryChange';
import type { ReactElement } from 'react';
import { useState } from 'react';

import type { IconName } from '@/components/ui/Icon';

import type { Scope } from '../logic/scope';
import { Fact, FactSentence, FactValue, WasLine } from './ScopeFacts';
import { LINK_CLASS } from '@/components/ui/linkClass';
import { cx } from '@/lib/cx';

type Trigger = RuleChangeFields['trigger'];

const triggerLook: Record<Trigger['by'], { word: string; icon: IconName; sentence: string }> = {
  ALWAYS: {
    word: 'Always',
    icon: 'bolt',
    sentence: 'Loaded on every turn of every agent it reaches.',
  },
  GLOB: {
    word: 'Files touched',
    icon: 'file',
    sentence: 'Loaded when an agent touches a matching file.',
  },
  RELEVANCE: {
    word: 'When relevant',
    icon: 'spark',
    sentence: 'The relevance picker adds it to a turn when it fits the task.',
  },
};

/** Patterns listed before "+N more" when a trigger has more than four. */
const GLOBS_SHOWN = 3;
const GLOBS_BEFORE_FOLDING = 4;

/** The patterns of a files trigger as chips; one the update adds is marked "+" in green. */
const GlobChips = ({
  globs,
  added,
}: {
  readonly globs: ReadonlyArray<string>;
  readonly added: ReadonlyArray<string>;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const folded = !open && globs.length > GLOBS_BEFORE_FOLDING;
  const shown = folded ? globs.slice(0, GLOBS_SHOWN) : globs;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {shown.map((glob) => (
        <span
          key={glob}
          className="rounded-chip bg-hover px-[5px] py-0.5 font-mono text-small text-fg"
        >
          {added.includes(glob) ? <span className="text-ok">+ </span> : null}
          {glob}
        </span>
      ))}
      {folded ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={cx(LINK_CLASS, 'rounded-control border-0 bg-transparent p-0 text-small')}
        >
          +{globs.length - GLOBS_SHOWN} more
        </button>
      ) : null}
    </span>
  );
};

/** The old trigger in words, for the struck "was" line. */
const triggerWords = (trigger: Trigger | null): string => {
  if (trigger === null) {
    return 'Listed';
  }
  const { word } = triggerLook[trigger.by];
  return trigger.by === 'GLOB' ? `${word}: ${trigger.globs.join(', ')}` : word;
};

/** The "was" line: none on a create, "unchanged" or the old value on an update. */
const TriggerWas = ({
  before,
  changed,
}: {
  readonly before: Scope | null;
  readonly changed: boolean;
}): ReactElement | null => {
  if (before === null) {
    return null;
  }
  return <WasLine was={changed ? triggerWords(before.trigger) : null} />;
};

/** The Trigger fact of a rule; "How agents get it" of a runbook, which has no trigger. */
export const TriggerFact = ({
  trigger,
  before,
  changed,
}: {
  readonly trigger: Trigger | null;
  /** The scope the request was made against; null on a create. */
  readonly before: Scope | null;
  readonly changed: boolean;
}): ReactElement => {
  if (trigger === null) {
    return (
      <Fact label="How agents get it" changed={changed}>
        <FactValue icon="list">Listed</FactValue>
        <FactSentence>
          Agents see its name and description and open it when the task calls for it. Runbooks have
          no trigger.
        </FactSentence>
        <TriggerWas before={before} changed={changed} />
      </Fact>
    );
  }
  const look = triggerLook[trigger.by];
  const beforeGlobs = before?.trigger?.by === 'GLOB' ? before.trigger.globs : [];
  const added =
    before === null
      ? []
      : (trigger.by === 'GLOB' ? trigger.globs : []).filter((glob) => !beforeGlobs.includes(glob));
  return (
    <Fact label="Trigger" changed={changed}>
      <FactValue icon={look.icon}>{look.word}</FactValue>
      {trigger.by === 'GLOB' ? <GlobChips globs={trigger.globs} added={added} /> : null}
      <FactSentence>{look.sentence}</FactSentence>
      <TriggerWas before={before} changed={changed} />
    </Fact>
  );
};
