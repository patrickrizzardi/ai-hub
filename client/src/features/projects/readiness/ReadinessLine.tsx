import type { ReactElement, ReactNode } from 'react';
import { useId, useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { inBackground } from '@/lib/background';
import type { AutoMergeReadiness } from '@shared/validation/AutoMergeReadiness';

import { TryAgain } from '../../pulls/list/PullNote';
import type { Project } from '../../library/api/types';
import { mergeChoices } from '../mergeChoices';
import { ReadinessDetail } from './ReadinessDetail';
import { missingItemsOf } from './readinessModel';
import { useAutoMergeReadiness } from './useAutoMergeReadiness';

type Tone = 'ok' | 'warn' | 'neutral' | 'crit';

const toneLook: Record<Tone, { strip: string; icon: string }> = {
  ok: { strip: 'bg-ok-soft ring-ok-edge', icon: 'text-ok' },
  warn: { strip: 'bg-warn-wash ring-warn-hair', icon: 'text-warn' },
  neutral: { strip: 'bg-surface-2 ring-line', icon: 'text-dim' },
  crit: { strip: 'bg-crit-soft ring-crit-edge', icon: 'text-crit' },
};

const Strip = ({
  tone,
  role,
  open = false,
  lead,
  setting,
  action,
}: {
  readonly tone: Tone;
  readonly role: 'status' | 'alert' | 'note';
  readonly open?: boolean;
  readonly lead: ReactNode;
  readonly setting?: ReactElement;
  readonly action?: ReactElement;
}): ReactElement => (
  <div
    role={role}
    className={cx(
      'flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2.5 rounded-control py-2.5 pr-2.5 pl-3.5 ring-1 ring-inset max-sm:p-3',
      toneLook[tone].strip,
      open && 'rounded-b-none',
    )}
  >
    <span className="flex min-w-0 flex-[1_1_360px] items-start gap-[9px] text-ui leading-[1.45] max-sm:basis-full [&_b]:font-semibold [&_code]:font-mono">
      {lead}
    </span>
    {setting}
    {action === undefined ? null : (
      <>
        <span aria-hidden="true" className="h-[18px] w-px bg-line-strong max-sm:hidden" />
        {action}
      </>
    )}
  </div>
);

const LeadIcon = ({
  tone,
  name,
}: {
  readonly tone: Tone;
  readonly name: 'checkCircle' | 'warn' | 'info';
}): ReactElement => <Icon name={name} size={16} className={cx('mt-px', toneLook[tone].icon)} />;

const MergeSetting = ({ project }: { readonly project: Project }): ReactElement => {
  const current = mergeChoices.find((choice) => choice.value === project.gitApprovals.merge);
  return (
    <span className="flex items-center gap-1.5 text-small text-dim max-sm:basis-full">
      Merging: <b className="font-medium text-fg">{current?.label ?? project.gitApprovals.merge}</b>
      <a
        href="#g-approvals"
        className="text-acc no-underline hover:text-acc-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center max-sm:px-2"
      >
        Change
      </a>
    </span>
  );
};

const ReadMore = ({
  open,
  controls,
  onToggle,
}: {
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
}): ReactElement => (
  <button
    type="button"
    aria-expanded={open}
    aria-controls={controls}
    onClick={onToggle}
    className="inline-flex h-7 items-center gap-1.5 rounded-control bg-transparent px-2.5 text-label font-medium whitespace-nowrap text-fg ring-1 ring-line-strong ring-inset hover:bg-hover max-sm:h-11 max-sm:px-3.5"
  >
    {open ? 'Show less' : 'Read more'}
    <Icon name="chevron" size={14} className={cx('text-dim', open ? '-rotate-90' : 'rotate-90')} />
  </button>
);

const verificationUrlOf = (project: Project, readiness: AutoMergeReadiness): string | null =>
  project.githubUrl === null || readiness.baseRef === null
    ? null
    : `${project.githubUrl}/blob/${readiness.baseRef}/verification.json`;

const Judged = ({
  project,
  readiness,
}: {
  readonly project: Project;
  readonly readiness: AutoMergeReadiness;
}): ReactElement => {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const ready = readiness.state === 'ready';
  const items = missingItemsOf(readiness);
  const waivedCount = readiness.kinds.filter((kind) => kind.state === 'waived').length;
  const tone: Tone = ready ? 'ok' : 'warn';
  return (
    <div>
      <Strip
        tone={tone}
        role="status"
        open={open}
        lead={
          <>
            <LeadIcon tone={tone} name={ready ? 'checkCircle' : 'warn'} />
            {ready ? (
              <span>
                <b>Auto-merge ready.</b>{' '}
                {waivedCount === 0
                  ? `All ${readiness.kinds.length} verification kinds covered or n/a`
                  : `${readiness.kinds.length - waivedCount} of ${readiness.kinds.length} verification kinds covered or n/a, ${waivedCount} waived by Chief,`}{' '}
                on <code>{readiness.baseRef}</code>.
              </span>
            ) : (
              <span>
                <b>Not set up for auto-merge.</b> Missing {items.length}:{' '}
                {items.map((item, index) => (
                  <span key={item.lead}>
                    {index === 0 ? '' : ' · '}
                    {item.lead}
                    {item.codes.map((code, codeIndex) => (
                      <span key={code}>
                        {codeIndex === 0 ? ' ' : ', '}
                        <code>{code}</code>
                      </span>
                    ))}
                  </span>
                ))}
              </span>
            )}
          </>
        }
        setting={<MergeSetting project={project} />}
        action={
          <ReadMore
            open={open}
            controls={detailId}
            onToggle={() => {
              setOpen((was) => !was);
            }}
          />
        }
      />
      {open ? (
        <ReadinessDetail
          id={detailId}
          readiness={readiness}
          verificationUrl={verificationUrlOf(project, readiness)}
        />
      ) : null}
    </div>
  );
};

export const ReadinessLine = ({ project }: { readonly project: Project }): ReactElement => {
  const query = useAutoMergeReadiness(project.id);
  if (project.githubUrl === null) {
    return (
      <Strip
        tone="neutral"
        role="note"
        lead={
          <>
            <LeadIcon tone="neutral" name="info" />
            <span>
              <b>Auto-merge needs a GitHub repository.</b> Work lands with git_merge, which asks you
              unless the merge setting is Never ask me.
            </span>
          </>
        }
      />
    );
  }
  if (query.data === undefined && !query.isError) {
    return (
      <Strip
        tone="neutral"
        role="status"
        lead={
          <>
            <Spinner size={14} label="Loading" className="mt-0.5" />
            <span>Checking whether {project.name} is set up for auto-merge…</span>
          </>
        }
        setting={<MergeSetting project={project} />}
      />
    );
  }
  const cantJudge = (reason: string): ReactElement => (
    <Strip
      tone="crit"
      role="alert"
      lead={
        <>
          <LeadIcon tone="crit" name="warn" />
          <span>
            <b>Can’t tell if {project.name} is set up for auto-merge.</b>{' '}
            <span className="font-mono text-small">{reason}</span>
          </span>
        </>
      }
      setting={<MergeSetting project={project} />}
      action={<TryAgain onRetry={() => inBackground(query.refetch())} />}
    />
  );
  if (query.data === undefined) return cantJudge(query.error.message);
  if (query.data.state === 'cantJudge') return cantJudge(query.data.problems.join('; '));
  return <Judged project={project} readiness={query.data} />;
};
