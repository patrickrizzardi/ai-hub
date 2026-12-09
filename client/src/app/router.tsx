import { createBrowserRouter, Navigate } from 'react-router';

import { EmptyState } from '@/components/ui/EmptyState';
import { AccountPage } from '@/features/auth/AccountPage';
import { BackupPage } from '@/features/backup/BackupPage';
import { withSignIn } from '@/features/auth/routes';
import { ArtifactsPage } from '@/features/artifacts/ArtifactsPage';
import { ArtifactViewerPage, BoardLinkRedirect } from '@/features/artifacts/ArtifactViewerPage';
import { BoardPage } from '@/features/board/BoardPage';
import { HubPage } from '@/features/hub/HubPage';
import { InboxPage } from '@/features/inbox/InboxPage';
import { LessonsPage } from '@/features/lessons/LessonsPage';
import { LibraryPage } from '@/features/library/LibraryPage';
import { McpServersPage } from '@/features/mcpServers/McpServersPage';
import { NotesPage } from '@/features/notes/NotesPage';
import { OrgPage } from '@/features/org/OrgPage';
import { ProjectsPage } from '@/features/projects/ProjectsPage';
import { PrProofPage } from '@/features/pulls/PrProofPage';
import { SchedulerPage } from '@/features/scheduler/SchedulerPage';
import { SecretsPage } from '@/features/secrets/SecretsPage';
import { ServicesPage } from '@/features/services/ServicesPage';
import { SessionsPage } from '@/features/sessions/SessionsPage';
import { SettingsLayout } from '@/features/settings/SettingsLayout';
import { SettingsPage } from '@/features/settings/SettingsPage';
import { ToolchainsPage } from '@/features/toolchains/ToolchainsPage';
import { UsagePage } from '@/features/usage/UsagePage';
import { ShowcasePage } from '@/features/dev/ShowcasePage';

import { AppShell } from './AppShell';

export const router = createBrowserRouter(
  withSignIn({
    element: <AppShell />,
    children: [
      { index: true, element: <Navigate to="/hub" replace /> },
      { path: 'hub', element: <HubPage /> },
      { path: 'board', element: <BoardPage /> },
      { path: 'scheduler', element: <SchedulerPage /> },
      { path: 'inbox', element: <InboxPage /> },
      { path: 'lessons', element: <LessonsPage /> },
      { path: 'notes', element: <NotesPage /> },
      // the Budget and How notes work tabs; the open note is ?note=ID
      { path: 'notes/:section', element: <NotesPage /> },
      { path: 'artifacts', element: <ArtifactsPage /> },
      // boards are gone: a migrated board kept its id as the artifact's
      { path: 'artifacts/boards', element: <Navigate to="/artifacts" replace /> },
      { path: 'artifacts/boards/:artifactId', element: <BoardLinkRedirect /> },
      { path: 'artifacts/:artifactId', element: <ArtifactViewerPage /> },
      { path: 'sessions', element: <SessionsPage /> },
      { path: 'library', element: <LibraryPage /> },
      { path: 'org', element: <OrgPage /> },
      { path: 'projects', element: <ProjectsPage /> },
      { path: 'projects/:projectId', element: <ProjectsPage /> },
      // a project's Library and Credentials sections; Overview is the project's own address
      { path: 'projects/:projectId/pulls/:number', element: <PrProofPage /> },
      { path: 'projects/:projectId/:section', element: <ProjectsPage /> },
      { path: 'usage', element: <UsagePage /> },
      {
        path: 'settings',
        element: <SettingsLayout />,
        children: [
          { index: true, element: <Navigate to="/settings/limits" replace /> },
          { path: 'limits', element: <SettingsPage /> },
          { path: 'secrets', element: <SecretsPage /> },
          { path: 'services', element: <ServicesPage /> },
          { path: 'toolchains', element: <ToolchainsPage /> },
          { path: 'mcp', element: <McpServersPage /> },
          { path: 'backups', element: <BackupPage /> },
          { path: 'account', element: <AccountPage /> },
        ],
      },
      // the atom showcase exists only under `vite dev`; a production build leaves it out
      ...(import.meta.env.DEV ? [{ path: 'dev/ui', element: <ShowcasePage /> }] : []),
      {
        path: '*',
        element: <EmptyState title="Page not found" description="Nothing lives at this address." />,
      },
    ],
  }),
);
