import type { SnapshotFrame } from './snapshot';
import { FRAME_REPORTER_SCRIPT } from './viewerScripts';

const BAKED_POLICY_START =
  /^(?<doctype>\s*<!doctype[^>]*>)?(?<policy><meta http-equiv="Content-Security-Policy" content="[^"]*">)/iu;

export const withFrameReporter = (frame: SnapshotFrame): string | null => {
  if (!frame.contentSecurityPolicy.includes("script-src 'unsafe-inline'")) return null;
  const start = BAKED_POLICY_START.exec(frame.html);
  if (start === null) return null;
  const end = start[0].length;
  return `${frame.html.slice(0, end)}<script>${FRAME_REPORTER_SCRIPT}</script>${frame.html.slice(end)}`;
};
