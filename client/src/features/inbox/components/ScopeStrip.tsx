import type { ChangeReach } from '@shared/validation/ChangeReach';
import type { ReactElement } from 'react';

import { Spinner } from '@/components/ui/Spinner';

import { useProjects, useRoles } from '../../library/api/queries';
import { useChangeReach } from '../api/queries';
import type { Scope, ScopeChanged, ScopedDetail } from '../logic/scope';
import { reachDiff, scopeChanged, scopeOf } from '../logic/scope';
import { Section } from './DetailParts';
import { Fact, FactSentence, FactValue, ReachBody, RoleList, WasLine } from './ScopeFacts';
import { TriggerFact } from './ScopeTrigger';

/*
 * The scope strip of a rule or runbook change (the approved Inbox mockup, frame 3): under the
 * header and before the reason, four facts say where the item applies, how agents get it, its roles
 * and who it reaches, so the owner never has to work scope out from the text. An update marks each
 * fact it changes and shows the old value.
 */

interface Names {
  readonly project: (projectId: number) => string;
  readonly roles: (roleIds: ReadonlyArray<number>) => Array<string>;
}

const AppliesFact = ({
  after,
  before,
  changed,
  names,
}: {
  readonly after: Scope;
  readonly before: Scope | null;
  readonly changed: boolean;
  readonly names: Names;
}): ReactElement => {
  const global = after.projectId === null;
  const wasName =
    before === null || before.projectId === null ? 'Global' : names.project(before.projectId);
  return (
    <Fact label="Applies in" changed={changed}>
      <FactValue icon={global ? 'globe' : 'projects'}>
        {after.projectId === null ? 'Global' : names.project(after.projectId)}
      </FactValue>
      <FactSentence>
        {global ? 'Every project. Not tied to one repo.' : 'Only sessions in this project.'}
      </FactSentence>
      {before === null ? null : <WasLine was={changed ? wasName : null} />}
    </Fact>
  );
};

/** What the roles fact tells in a sentence: a project item takes none, a global one with none is by hand only. */
const rolesSentence = (kind: string, after: Scope): string => {
  if (after.projectId !== null) {
    return `A project ${kind} takes no roles: it reaches every agent linked to the project.`;
  }
  return after.roleIds.length === 0
    ? 'No roles: only agents it is attached to by hand get it.'
    : 'Any agent with one of these roles gets it, including agents given the role later.';
};

const RolesWas = ({
  before,
  changed,
  names,
}: {
  readonly before: Scope | null;
  readonly changed: boolean;
  readonly names: Names;
}): ReactElement | null => {
  if (before === null) {
    return null;
  }
  if (!changed) {
    return <WasLine was={null} />;
  }
  return (
    <p className="m-0 flex flex-wrap items-center gap-1.5 text-small text-dim">
      was{' '}
      {before.roleIds.length === 0 ? (
        <s className="text-prose decoration-crit">None</s>
      ) : (
        <RoleList names={names.roles(before.roleIds)} struck />
      )}
    </p>
  );
};

const RolesFact = ({
  kind,
  after,
  before,
  changed,
  names,
}: {
  readonly kind: string;
  readonly after: Scope;
  readonly before: Scope | null;
  readonly changed: boolean;
  readonly names: Names;
}): ReactElement => (
  <Fact label="Roles" changed={changed}>
    {after.roleIds.length === 0 ? (
      <span className="text-ui text-prose">None</span>
    ) : (
      <RoleList names={names.roles(after.roleIds)} />
    )}
    <FactSentence>{rolesSentence(kind, after)}</FactSentence>
    <RolesWas before={before} changed={changed} names={names} />
  </Fact>
);

const ReachBodyOf = ({
  reach,
  pending,
  updating,
}: {
  readonly reach: ReturnType<typeof useChangeReach>;
  readonly pending: boolean;
  readonly updating: boolean;
}): ReactElement => {
  if (reach.isPending) {
    return <Spinner size={14} label="Working out who it reaches" />;
  }
  if (reach.isError) {
    return (
      <p role="alert" className="m-0 text-small text-warn">
        Who it reaches could not be read: {reach.error.message}
      </p>
    );
  }
  const split = splitOf(reach.data, pending && updating);
  return (
    <ReachBody
      after={reach.data.after}
      before={split === null ? null : (reach.data.before?.length ?? null)}
      diff={split}
    />
  );
};

/** The gain, lose and keep split, only for a waiting update; once decided the item already is the after. */
const splitOf = (
  reach: ChangeReach,
  waitingUpdate: boolean,
): ReturnType<typeof reachDiff> | null =>
  waitingUpdate && reach.before !== null ? reachDiff(reach.before, reach.after) : null;

/**
 * What the owner reads before the reason: where the change applies, its trigger, its roles and who
 * it reaches. Facts after the change come from the request's proposed fields, the old ones from its
 * base, and who is reached from the hub (the Library's own resolver), never worked out from roles here.
 */
export const ScopeStrip = ({ detail }: { readonly detail: ScopedDetail }): ReactElement => {
  const roles = useRoles().data;
  const projects = useProjects().data;
  const reach = useChangeReach(detail.id, true);
  const pending = detail.status === 'pending';
  const after = scopeOf(detail.proposed);
  const before =
    detail.operation === 'update' && detail.base !== null ? scopeOf(detail.base) : null;
  const changed: ScopeChanged =
    before === null
      ? { applies: false, trigger: false, roles: false }
      : scopeChanged(before, after);
  const names: Names = {
    project: (projectId) =>
      projects?.find((project) => project.id === projectId)?.name ?? `project ${projectId}`,
    roles: (roleIds) =>
      roleIds.map((roleId) => roles?.find((role) => role.id === roleId)?.name ?? `role ${roleId}`),
  };
  const split = reach.data === undefined ? null : splitOf(reach.data, pending && before !== null);
  const reachChanged = split !== null && (split.gains.length > 0 || split.loses.length > 0);
  return (
    <Section
      title="Where it applies and who gets it"
      label="Scope"
      aside={
        pending && before !== null ? (
          <span className="text-label text-dim">· after approval</span>
        ) : undefined
      }
    >
      <div className="grid grid-cols-[1.1fr_1.2fr_1fr_1.5fr] overflow-hidden rounded-control bg-surface ring-1 ring-line ring-inset max-[760px]:grid-cols-1">
        <AppliesFact after={after} before={before} changed={changed.applies} names={names} />
        <TriggerFact trigger={after.trigger} before={before} changed={changed.trigger} />
        <RolesFact
          kind={detail.kind}
          after={after}
          before={before}
          changed={changed.roles}
          names={names}
        />
        <Fact label="Reaches" changed={reachChanged}>
          <ReachBodyOf reach={reach} pending={pending} updating={before !== null} />
        </Fact>
      </div>
    </Section>
  );
};
