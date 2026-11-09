import type { ServiceSettingsView } from '@shared/validation/Services';

/*
 * The words the Services page says about each catalog service beyond what its settings carry: a
 * few example tags, an image the field refuses, where the tags are listed, and how the service
 * keeps projects apart. A service the hub adds later reads the generic lines until it gets its own.
 */

interface CatalogText {
  /** Tags the field's hint offers as examples, newest first. */
  readonly examples: ReadonlyArray<string>;
  /** An image of another publisher, named as what the field refuses. */
  readonly otherImage: string;
  /** Where the official repository lists its tags. */
  readonly tagsUrl: string;
  /**
   * The registry the image is on, as the field's hint names it before any lookup has answered (a
   * lookup's answer names it itself).
   */
  readonly registry: string;
  /** What it is beyond its image, before how it keeps projects apart. */
  readonly speaks?: string;
}

const texts: Partial<Record<string, CatalogText>> = {
  postgres: {
    examples: ['18', '17.6', '17-bookworm'],
    otherImage: 'bitnami/postgresql',
    tagsUrl: 'https://hub.docker.com/_/postgres/tags',
    registry: 'Docker Hub',
  },
  mysql: {
    examples: ['9.7', '8.4', '8.0.40'],
    otherImage: 'bitnami/mysql',
    tagsUrl: 'https://hub.docker.com/_/mysql/tags',
    registry: 'Docker Hub',
  },
  dragonfly: {
    examples: ['1.38.0', '1.34.1'],
    otherImage: 'redis',
    tagsUrl: 'https://github.com/dragonflydb/dragonfly/releases',
    registry: 'GitHub Container Registry',
    speaks: 'speaks the Redis protocol',
  },
};

/** The image's short name, as the card's line says it ("dragonfly" for its registry path). */
export const imageName = (setting: ServiceSettingsView): string =>
  setting.repository.split('/').at(-1) ?? setting.repository;

export const catalogText = (setting: ServiceSettingsView): CatalogText =>
  texts[setting.service] ?? {
    examples: setting.allowedVersions.fallback,
    otherImage: 'another/image',
    tagsUrl: `https://hub.docker.com/r/${setting.repository}/tags`,
    registry: 'Docker Hub',
  };

/** How the service keeps projects apart, as the card's switch line ends. */
export const isolationText = (setting: ServiceSettingsView): string => {
  const { speaks } = catalogText(setting);
  if (setting.isolation === 'shared-instance') {
    return 'one container per version, shared. Each project gets its own user, which sees only its own databases';
  }
  return speaks === undefined
    ? "one container per project, so no project can see another's databases"
    : `${speaks} · one container per project`;
};

/**
 * The warning the Services page and the attach dialog show at their top, always: what the hub runs
 * is for tests, and a wipe, an upgrade or a lost volume erases what it holds.
 */
export const TESTING_ONLY = {
  lead: 'Services are for testing only.',
  rest: 'Do not keep production data in them: a wipe, an upgrade or a lost volume erases it.',
} as const;
