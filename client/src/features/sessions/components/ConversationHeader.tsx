import type { ReactElement, ReactNode } from 'react';

import type { Agent } from '../../library/api/types';
import type { SessionView } from '../api/types';
import { ContentsMenu } from '../contents/ContentsMenu';
import type { ContentsModel } from '../contents/useContentsModel';
import type { ContextFill } from '../logic/present';
import { PhoneSessionHeader } from '../phone/PhoneSessionHeader';
import { MediaButton } from './MediaButton';
import { SessionArtifactsButton } from './SessionArtifactsButton';
import { SessionHeader } from './SessionHeader';
import { SessionPullsButton } from './SessionPullsButton';

interface ConversationHeaderProps {
  readonly session: SessionView;
  readonly agent: Agent | undefined;
  readonly agentName: string;
  readonly projectName: string;
  readonly handedToName: string;
  readonly live: boolean;
  readonly agentCount: number;
  readonly agentsRunning: number;
  readonly fill: ContextFill | null;
  readonly contextText: string | null;
  readonly openToolName: string | null;
  readonly contents: ContentsModel | null;
  readonly media: { readonly count: number; readonly unseen: boolean };
  readonly phone:
    | {
        readonly onBack: () => void;
        readonly agentsPane: ReactNode;
        readonly onOpenAgents: () => void;
      }
    | undefined;
}

export const ConversationHeader = ({
  session,
  agent,
  agentName,
  projectName,
  handedToName,
  live,
  agentCount,
  agentsRunning,
  fill,
  contextText,
  openToolName,
  contents,
  media,
  phone,
}: ConversationHeaderProps): ReactElement => {
  if (phone !== undefined) {
    return (
      <PhoneSessionHeader
        session={session}
        agent={agent}
        agentName={agentName}
        projectName={projectName}
        handedToName={handedToName}
        live={live}
        agentCount={agentCount}
        agentsRunning={agentsRunning}
        fill={fill}
        onBack={phone.onBack}
        agentsPane={phone.agentsPane}
        onOpenAgents={phone.onOpenAgents}
        viewRows={
          <>
            {contents === null ? null : <ContentsMenu model={contents} row />}
            {media.count === 0 ? null : (
              <MediaButton count={media.count} unseen={media.unseen} row />
            )}
            <SessionPullsButton sessionId={session.id} row />
            <SessionArtifactsButton sessionId={session.id} row />
          </>
        }
      />
    );
  }
  return (
    <SessionHeader
      session={session}
      agent={agent}
      agentName={agentName}
      projectName={projectName}
      agentsRunning={agentsRunning}
      live={live}
      handedToName={handedToName}
      contextText={contextText}
      openToolName={openToolName}
      {...(contents === null ? {} : { contents: <ContentsMenu model={contents} /> })}
      {...(media.count === 0
        ? {}
        : { media: <MediaButton count={media.count} unseen={media.unseen} /> })}
      pulls={<SessionPullsButton sessionId={session.id} />}
      artifacts={<SessionArtifactsButton sessionId={session.id} />}
    />
  );
};
