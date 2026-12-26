import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { NoteTag } from '@/components/ui/NoteTag';
import type { McpServerView } from '@shared/validation/McpServer';

import { useServers } from '../../hostAccess/api/queries';
import { databaseKindWords, databasePlaceWords } from '../../mcpServers/logic/databaseDraft';

export const useBastionName = (server: McpServerView): string | null => {
  const names = new Map((useServers().data ?? []).map((row) => [row.id, row.name]));
  const bastionServerId = server.database?.bastionServerId ?? null;
  return bastionServerId === null
    ? null
    : (names.get(bastionServerId) ?? `server ${bastionServerId}`);
};

export const scopeOf = (server: McpServerView, bastionName: string | null): string => {
  if (server.database === null) {
    return server.url;
  }
  const place = databasePlaceWords(server.database);
  return bastionName === null ? place : `${place} · via ${bastionName}`;
};

export const McpRowNotes = ({ server }: { readonly server: McpServerView }): ReactElement => (
  <>
    {server.database === null ? null : (
      <Badge tone="outline" size="sm">
        {databaseKindWords[server.database.kind]}
      </Badge>
    )}
    {server.testResult?.ok === false ? (
      <NoteTag tone="warn" tip={server.testResult.error ?? 'The last Test failed'}>
        test failed
      </NoteTag>
    ) : null}
  </>
);

export const McpToolWords = ({ server }: { readonly server: McpServerView }): ReactElement => {
  if (server.database === null) {
    return (
      <>
        Agents see its tools as <code className="font-mono">mcp__{server.name}__&lt;tool&gt;</code>.
      </>
    );
  }
  return (
    <>
      Agents see its tool as <code className="font-mono">mcp__{server.name}__query</code>.{' '}
      {server.database.kind === 'redis' ? 'One Redis command' : 'One SQL statement'} per call. Every
      query stops at 60 s; results are capped at 500 rows or 256 KB and marked truncated.
    </>
  );
};
