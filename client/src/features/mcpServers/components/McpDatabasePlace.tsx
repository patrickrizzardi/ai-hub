import type { ReactElement } from 'react';

import type { McpDatabaseView } from '@shared/validation/McpServer';

import { databasePlaceWords } from '../logic/databaseDraft';

export const McpDatabasePlace = ({
  database,
  bastionName,
}: {
  readonly database: McpDatabaseView;
  readonly bastionName: string | null;
}): ReactElement => (
  <span className="font-mono text-small leading-[1.4] [overflow-wrap:anywhere] text-dim">
    {databasePlaceWords(database)}
    <span className="mt-[3px] block font-sans">
      {database.bastionServerId === null ? (
        'Direct'
      ) : (
        <>
          Through{' '}
          <span className="text-prose">{bastionName ?? `server ${database.bastionServerId}`}</span>
        </>
      )}
      {' · '}
      {database.tls ? 'TLS' : 'no TLS'}
    </span>
  </span>
);
