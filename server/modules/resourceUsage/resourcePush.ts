import type { ResourceUsageMessage } from '../../../shared/validation/ResourceUsage';
import { liveUsageFor } from './liveView';
import type { Sample } from './sampleCycle';

export type ResourcePublisher = (userId: number, message: ResourceUsageMessage) => void;

let publisher: ResourcePublisher = () => undefined;

export const setResourcePublisher = (next: ResourcePublisher): void => {
  publisher = next;
};

const watchingConnections = new Map<number, number>();

export const watchResource = (userId: number): void => {
  watchingConnections.set(userId, (watchingConnections.get(userId) ?? 0) + 1);
};

export const unwatchResource = (userId: number): void => {
  const remaining = (watchingConnections.get(userId) ?? 0) - 1;
  if (remaining > 0) watchingConnections.set(userId, remaining);
  else watchingConnections.delete(userId);
};

export const resourceWatchersOf = (userId: number): number => watchingConnections.get(userId) ?? 0;

export const pushResourceUsage = async (sample: Sample, minuteClosed: boolean): Promise<void> => {
  await Promise.all(
    [...watchingConnections.keys()].map(async (userId) => {
      try {
        const row = await liveUsageFor(userId, sample);
        publisher(userId, { type: 'rowUpdated', kind: 'resourceUsage', row, minuteClosed });
      } catch (error) {
        console.error(`Pushing the resource use to user ${userId} failed`, error);
      }
    }),
  );
};
