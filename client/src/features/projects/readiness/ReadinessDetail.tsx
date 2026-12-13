import type { ReactElement, ReactNode } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import type { AutoMergeReadiness, KindReadiness } from '@shared/validation/AutoMergeReadiness';

import type { SetupRow } from './readinessModel';
import {
  branchOf,
  evidenceFiles,
  isCoveredOrNa,
  kindsInGroup,
  setupRowsOf,
} from './readinessModel';

type ChipTone = 'covered' | 'na' | 'waived' | 'missing';

const chipLook: Record<ChipTone, string> = {
  covered: 'border-ok-edge bg-ok-soft text-ok',
  na: 'border-dashed border-control-edge bg-transparent font-medium text-prose',
  waived: 'border-warn-hair bg-transparent text-warn',
  missing: 'border-warn-hair bg-warn-wash text-warn',
};

const chipIcon: Record<ChipTone, 'check' | 'minus' | 'warn'> = {
  covered: 'check',
  na: 'minus',
  waived: 'warn',
  missing: 'warn',
};

const StatusChip = ({
  tone,
  label,
}: {
  readonly tone: ChipTone;
  readonly label: string;
}): ReactElement => (
  <span
    className={cx(
      'inline-flex h-[22px] flex-none items-center gap-[5px] rounded-chip border px-[7px] text-small font-semibold whitespace-nowrap',
      chipLook[tone],
    )}
  >
    <Icon name={chipIcon[tone]} size={12} />
    {label}
  </span>
);

const GroupHead = ({
  title,
  subtitle,
  count,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly count: string;
}): ReactElement => (
  <div
    role="presentation"
    className="flex flex-wrap items-baseline gap-x-2.5 border-t border-line px-3.5 pt-3 pb-2 first:border-t-0"
  >
    <h3 className="m-0 text-label font-semibold">{title}</h3>
    <span className="text-small text-dim max-sm:hidden">{subtitle}</span>
    <span className="ml-auto font-mono text-small text-dim">{count}</span>
  </div>
);

const Row = ({
  name,
  catches,
  missing,
  children,
}: {
  readonly name: string;
  readonly catches: ReactNode;
  readonly missing: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <li
    className={cx(
      'grid grid-cols-[180px_minmax(0,1fr)_340px] items-start gap-x-4 border-t border-line px-3.5 py-2 text-ui leading-[1.45] max-sm:grid-cols-[minmax(0,1fr)] max-sm:gap-y-1 max-sm:py-2.5',
      missing && 'bg-warn-wash',
    )}
  >
    <span className="font-mono text-ui font-medium [overflow-wrap:anywhere]">{name}</span>
    <span className="text-dim max-sm:text-small">{catches}</span>
    <span className="flex min-w-0 items-start gap-2">{children}</span>
  </li>
);

const Why = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="pt-0.5 text-small leading-[1.45] [overflow-wrap:anywhere] text-prose [&_code]:font-mono [&_code]:text-fg">
    {children}
  </span>
);

const KindEvidence = ({ kind }: { readonly kind: KindReadiness }): ReactElement => {
  if (kind.state === 'covered') {
    return (
      <>
        <StatusChip tone="covered" label="Covered" />
        <Why>
          by <code>{kind.check}</code> ·{' '}
          <span className="font-mono">{evidenceFiles(kind.defines)}</span>
        </Why>
      </>
    );
  }
  if (kind.state === 'na') {
    return (
      <>
        <StatusChip tone="na" label="n/a" />
        <Why>“{kind.reason}”</Why>
      </>
    );
  }
  if (kind.state === 'waived') {
    return (
      <>
        <StatusChip tone="waived" label="Waived" />
        <Why>waived by Chief: “{kind.reason}”</Why>
      </>
    );
  }
  return (
    <>
      <StatusChip tone="missing" label="Missing" />
      <Why>{kind.problem}</Why>
    </>
  );
};

const KindRow = ({ kind }: { readonly kind: KindReadiness }): ReactElement => (
  <Row name={kind.id} catches={kind.catches} missing={kind.state === 'missing'}>
    <KindEvidence kind={kind} />
  </Row>
);

const SetupRowItem = ({ row }: { readonly row: SetupRow }): ReactElement => (
  <Row name={row.id} catches={row.catches} missing={row.state === 'missing'}>
    <StatusChip
      tone={row.state === 'found' ? 'covered' : 'missing'}
      label={row.state === 'found' ? 'Found' : 'Missing'}
    />
    <Why>{row.detail}</Why>
  </Row>
);

const KindGroup = ({
  title,
  subtitle,
  kinds,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly kinds: ReadonlyArray<KindReadiness>;
}): ReactElement => (
  <>
    <GroupHead
      title={title}
      subtitle={subtitle}
      count={`${kinds.filter(isCoveredOrNa).length} of ${kinds.length} covered, n/a or waived`}
    />
    <ul aria-label={title} className="m-0 list-none p-0">
      {kinds.map((kind) => (
        <KindRow key={kind.id} kind={kind} />
      ))}
    </ul>
  </>
);

const time = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export const ReadinessDetail = ({
  id,
  readiness,
  verificationUrl,
}: {
  readonly id: string;
  readonly readiness: AutoMergeReadiness;
  readonly verificationUrl: string | null;
}): ReactElement => {
  const setup = setupRowsOf(readiness);
  const core = kindsInGroup(readiness, 'core');
  const webUi = kindsInGroup(readiness, 'webUi');
  return (
    <div
      id={id}
      className="[margin-top:-1px] rounded-b-control bg-panel ring-1 ring-line ring-inset"
    >
      <GroupHead
        title={`Setup on ${branchOf(readiness)}`}
        subtitle="what every kind below relies on"
        count={`${setup.filter((row) => row.state === 'found').length} of ${setup.length}`}
      />
      <ul aria-label={`Setup on ${branchOf(readiness)}`} className="m-0 list-none p-0">
        {setup.map((row) => (
          <SetupRowItem key={row.id} row={row} />
        ))}
      </ul>
      {core.length === 0 ? null : (
        <KindGroup title="Verification kinds · core" subtitle="every project" kinds={core} />
      )}
      {webUi.length === 0 ? null : (
        <KindGroup
          title="Verification kinds · web UI"
          subtitle="projects with a web UI"
          kinds={webUi}
        />
      )}
      <div className="flex flex-wrap items-center gap-3 border-t border-line px-3.5 py-2.5 text-small text-dim">
        <span>
          Read from <code className="font-mono">{readiness.baseRef}</code> at{' '}
          <span className="font-mono">{readiness.baseSha?.slice(0, 7)}</span>,{' '}
          {time(readiness.readAt)}.
        </span>
        {verificationUrl === null ? null : (
          <a
            href={verificationUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-acc no-underline hover:text-acc-2"
          >
            Open verification.json on GitHub ↗
          </a>
        )}
      </div>
    </div>
  );
};
