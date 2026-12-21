export interface ShareConfig {
  port: number;
  dataDirectory: string;
  inboxDirectory: string;
  access: { teamDomain: string; audience: string } | null;
}

export const configFromEnvironment = (
  environment: Record<string, string | undefined>,
): ShareConfig => {
  const teamDomain = environment['ACCESS_TEAM_DOMAIN'] ?? '';
  const audience = environment['ACCESS_AUDIENCE'] ?? '';
  return {
    port: Number(environment['PORT'] ?? '3400'),
    dataDirectory: environment['SHARE_DATA_DIR'] ?? '/share-data',
    inboxDirectory: environment['SHARE_INBOX_DIR'] ?? '/share-inbox',
    access: teamDomain === '' || audience === '' ? null : { teamDomain, audience },
  };
};
