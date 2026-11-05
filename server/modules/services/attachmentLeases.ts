import Session from '../../database/models/Session';
import { holdersFor, namesOf, sessionOf, WORK_HOLDER } from './attachmentRows';
import type { AttachmentCtx } from './attachmentRows';
import { UUID } from './attachmentViews';
import { ServicesError } from './errors';

/*
 * The lease check of everything that drops a project's data on a service (a detach, a project's
 * delete, an edit that removes a database): refused while a session of the project holds the
 * instance, naming the sessions. The caller holds the project's lock, which every launch takes its
 * leases under, so no session of the project takes one between this check and the drop.
 */

// How a refusal names a lease holder: a session by its title, the hub's own work, or a terminal.
const holderNames = async (holders: ReadonlyArray<string>): Promise<Array<string>> => {
  const ids = holders.flatMap((who) => {
    const session = sessionOf(who);
    return session === null || !UUID.test(session) ? [] : [session];
  });
  const sessions =
    ids.length === 0
      ? []
      : await Session.findAll({ where: { id: ids }, attributes: ['id', 'title'] });
  return holders.map((who) => {
    if (who === WORK_HOLDER) return 'an attach or an edit under way';
    const session = sessionOf(who);
    if (session === null) return 'a terminal';
    return sessions.find(({ id }) => id === session)?.title ?? 'an untitled session';
  });
};

/*
 * Refused while a session (or, for a per-project instance, anything) holds an instance of these.
 * `then` ends the message: what the owner can do once the sessions end.
 */
export const refuseLeased = async (
  ctx: AttachmentCtx,
  rows: ReadonlyArray<{ instanceId: number; projectId: number; service: string }>,
  then = 'Remove it',
): Promise<void> => {
  const holders = [
    ...new Set(
      rows.flatMap((row) =>
        holdersFor(
          ctx.instances.leaseHolders(row.instanceId),
          ctx.registry.get(row.service).isolation === 'shared-instance' ? row.projectId : null,
        ),
      ),
    ),
  ];
  if (holders.length === 0) return;
  throw new ServicesError(
    `${holders.length} ${holders.length === 1 ? 'session is' : 'sessions are'} using it: ${namesOf(await holderNames(holders))}. ${then} when ${holders.length === 1 ? 'it ends' : 'they end'}.`,
    'conflict',
    'attachmentInUse',
  );
};
