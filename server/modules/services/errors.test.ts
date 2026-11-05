import { describe, expect, test } from 'bun:test';
import { dragonfly } from './definitions/dragonfly';
import { mysql } from './definitions/mysql';
import { postgres } from './definitions/postgres';
import { removalEffect, removalEffectOfAll } from './errors';

/*
 * What removing an attachment is said to delete. High tier (data integrity): the message an owner
 * or an agent reads before a removal must not say less than the removal does. Bug caught, one per
 * row: "drops its databases" for a Postgres or Dragonfly attachment, whose removal deletes the
 * project's whole instance (container and data volume) with any database or key the attachment does
 * not list; a Dragonfly removal described in databases it does not have.
 */

describe('removalEffect', () => {
  test.each([
    {
      name: 'Postgres, one instance per project',
      said: removalEffect(postgres),
      is: "removing an attachment removes the project's whole Postgres instance, its container and data volume, including any database the attachment does not list",
    },
    {
      name: 'Dragonfly, one instance per project and no databases',
      said: removalEffect(dragonfly),
      is: "removing an attachment removes the project's whole Dragonfly instance, its container and data volume, including every key",
    },
    {
      name: 'MySQL, a shared server',
      said: removalEffect(mysql),
      is: "removing an attachment drops its databases, their scratch databases and the project's user from the shared MySQL server",
    },
    {
      name: 'the catalog, for a message about no one service',
      said: removalEffectOfAll([postgres, mysql, dragonfly]),
      is: "removing an attachment deletes its databases; for Postgres and Dragonfly it removes the project's whole instance, container and data volume, including any database or key the attachment does not list",
    },
  ])('$name', ({ said, is }) => {
    expect(said).toBe(is);
  });
});
