import type { ReactElement } from 'react';
import { Link, useParams } from 'react-router';

import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';

import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useAllSessions } from '../sessions/api/queries';
import { BoardViewer } from './BoardViewer';
import { useBoard, useBoards } from './api/boardQueries';

const BackBar = ({ children }: { readonly children?: ReactElement }): ReactElement => (
  <div className="flex h-12 flex-none items-center gap-2.5 border-b border-line-solid bg-rail pr-3.5 pl-2.5">
    <Link
      to="/artifacts/boards"
      className="inline-flex items-center gap-1 rounded-control px-2 py-1.5 text-ui text-dim no-underline hover:bg-surface-2 hover:text-fg"
    >
      <Icon name="left" size={14} />
      Boards
    </Link>
    {children}
  </div>
);

/** /artifacts/boards/:boardId: loads the board, then hands it to the board viewer. */
export const ArtifactBoardPage = (): ReactElement => {
  useLibrarySocket();
  const { boardId = '' } = useParams();
  const board = useBoard(boardId);
  const known = useBoards().data?.find((row) => row.id === boardId);
  // warms the session list the chat's picker reads, while the board itself loads
  useAllSessions();

  if (board.isPending) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <BackBar>
          <span
            className="h-3 w-[220px] animate-pulse-dot rounded-chip bg-hover"
            aria-hidden="true"
          />
        </BackBar>
        <div className="flex min-h-0 flex-1">
          <div role="status" className="flex flex-1 items-start gap-2 p-5 text-ui text-dim">
            <Spinner size={13} label="Loading the board" />
            Loading {known === undefined ? 'the board' : `“${known.title}”`}…
          </div>
          <aside className="hidden w-[400px] flex-none border-l border-line-solid bg-rail lg:block">
            <div role="status" className="flex items-center gap-2 p-4 text-ui text-dim">
              <Spinner size={13} label="Loading the chat" />
              Loading the chat…
            </div>
          </aside>
        </div>
      </div>
    );
  }
  if (board.isError) {
    const missing = board.error.status === 404 || board.error.status === 400;
    return (
      <div className="flex h-full min-h-0 flex-col bg-region">
        <BackBar />
        <EmptyState
          className="mx-auto max-w-[520px] py-16"
          icon={<Icon name="warn" size={28} />}
          title={missing ? 'This board does not exist' : 'The board could not be loaded'}
          description={
            missing
              ? `No board has the id ${boardId}. The link may be mistyped, or point to another hub.`
              : `${board.error.message} Nothing is lost: boards are kept in the hub’s database.`
          }
          action={
            missing ? (
              <Link to="/artifacts/boards" className="inline-flex">
                <Button variant="secondary">
                  <Icon name="left" size={14} />
                  Back to Boards
                </Button>
              </Link>
            ) : (
              <Button onClick={() => void board.refetch()}>
                <Icon name="retry" size={14} />
                Try again
              </Button>
            )
          }
        />
      </div>
    );
  }
  return <BoardViewer key={board.data.id} board={board.data} />;
};
