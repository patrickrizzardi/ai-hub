import { DEFAULT_HTTPS_PORT, listedEntryFor } from './hostEntry';
import type { HostEntry } from './hostEntry';
import { driveOk, driveRefused } from './result';
import type { DriveResult } from './result';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export const routeOf = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : null;
  } catch {
    return null;
  }
};

export const checkDriveUrl = (
  text: string,
  allowedHosts: ReadonlyArray<HostEntry>,
): DriveResult<string> => {
  const parsed = URL.parse(text);
  if (parsed === null) {
    return driveRefused(
      `"${text}" is not a URL. Give the app's address in the sandbox, such as http://localhost:3000/.`,
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return driveRefused(`Only http and https URLs are opened, not ${parsed.protocol}`);
  }
  if (LOCAL_HOSTS.has(parsed.hostname)) return driveOk(parsed.href);
  const port = parsed.port === '' ? DEFAULT_HTTPS_PORT : Number(parsed.port);
  if (listedEntryFor(allowedHosts, parsed.hostname, port) === null) {
    return driveRefused(
      `${parsed.hostname} is refused: the browser opens only the app in the sandbox, on localhost, 127.0.0.1 or [::1] with the app's port, and the hosts on the project's allowed browser hosts`,
    );
  }
  if (parsed.protocol !== 'https:') {
    return driveRefused(
      `${parsed.hostname} is an allowed outside host, which is opened over https only`,
    );
  }
  return driveOk(parsed.href);
};
