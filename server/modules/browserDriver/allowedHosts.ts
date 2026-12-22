import { UniqueConstraintError } from 'sequelize';
import BrowserAllowedHost from '../../database/models/BrowserAllowedHost';
import { HostEntryInputSchema } from './hostEntry';
import type { HostEntry } from './hostEntry';
import * as v from 'valibot';
import type { BrowserAllowedHostView } from '../../../shared/validation/BrowserAllowedHost';
import { LibraryError } from '../library';
import { findProject } from '../projects';

const viewOf = (row: BrowserAllowedHost): BrowserAllowedHostView => ({
  id: row.id,
  projectId: row.projectId,
  host: row.host,
  port: row.port,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const alreadyListed = ({ host, port }: HostEntry): LibraryError =>
  new LibraryError(`${host}:${port} is already on this project's list`, 'conflict');

const findHost = async (
  userId: number,
  projectId: number,
  hostId: number,
): Promise<BrowserAllowedHost> => {
  const row = await BrowserAllowedHost.findOne({ where: { id: hostId, projectId, userId } });
  if (row === null) throw new LibraryError('No such allowed host', 'notFound');
  return row;
};

export const listAllowedHosts = async (
  userId: number,
  projectId: number,
): Promise<Array<BrowserAllowedHostView>> => {
  await findProject(userId, projectId);
  const rows = await BrowserAllowedHost.findAll({
    where: { projectId, userId },
    order: [['id', 'ASC']],
  });
  return rows.map(viewOf);
};

export const createAllowedHost = async (
  userId: number,
  projectId: number,
  body: unknown,
): Promise<BrowserAllowedHostView> => {
  const entry = v.parse(HostEntryInputSchema, body);
  await findProject(userId, projectId);
  try {
    return viewOf(await BrowserAllowedHost.create({ projectId, userId, ...entry }));
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw alreadyListed(entry);
    throw error;
  }
};

export const updateAllowedHost = async (
  userId: number,
  projectId: number,
  hostId: number,
  body: unknown,
): Promise<BrowserAllowedHostView> => {
  const entry = v.parse(HostEntryInputSchema, body);
  const row = await findHost(userId, projectId, hostId);
  try {
    return viewOf(await row.update({ ...entry, updatedAt: new Date() }));
  } catch (error) {
    if (error instanceof UniqueConstraintError) throw alreadyListed(entry);
    throw error;
  }
};

export const deleteAllowedHost = async (
  userId: number,
  projectId: number,
  hostId: number,
): Promise<void> => {
  const row = await findHost(userId, projectId, hostId);
  await row.destroy();
};

export const allowedHostsOfProject = async (
  projectId: number | null,
): Promise<ReadonlyArray<HostEntry>> => {
  if (projectId === null) return [];
  const rows = await BrowserAllowedHost.findAll({
    where: { projectId },
    attributes: ['host', 'port'],
  });
  return rows.map(({ host, port }) => ({ host, port }));
};
