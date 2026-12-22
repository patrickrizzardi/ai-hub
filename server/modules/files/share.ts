import { basename } from 'node:path';
import type { SessionFile } from '../../../shared/validation/SessionFile';
import type { RunScratch } from '../claude/runScratch';
import { readConfined } from '../images/share';
import { inspectSharedFile, sharedByteCap, unsupportedSharedName } from './sharedMedia';
import { storeAgentFile } from './store';

/*
 * A file an agent shares (claude/tools/shareFile.ts), the file version of share_image
 * (images/share.ts): its bytes copied into the session's files at the moment of the call, so a
 * file changed or deleted later changes nothing that was shared.
 *
 * Where it may come from is exactly where share_image reads from, by the same confined read
 * (images/share.ts readConfined: the run's working directory, its sandbox /tmp and HOME, its
 * tool-results folder, every symlink followed and the final open checked), with the cap of the kind
 * the path's name asks for, so an over-cap file is refused from its size, unread. What it may be is
 * what an owner's upload may be, by the same inspection (files/sniff.ts inspectFile): the kind from
 * the bytes, the caps of that kind, Office files converted to text; and also a video and an archive
 * (files/sharedMedia.ts), which an upload cannot be. A name with no supported extension is refused.
 *
 * It is stored as a file of source `agent` (migration 152) with the path as the agent knows it,
 * and rides in no message. O(size) time and memory.
 */
export const shareFile = async (input: {
  userId: number;
  sessionId: string;
  cwd: string;
  // the running agent's sandbox scratch; absent when no process of the session runs
  scratch?: RunScratch | undefined;
  path: string;
}): Promise<SessionFile> => {
  const askedName = basename(input.path);
  const maxBytes = sharedByteCap(askedName);
  if (maxBytes === null) throw unsupportedSharedName(askedName);
  const { data, shownPath } = await readConfined(input.cwd, input.scratch, input.path, {
    noun: 'file',
    maxBytes,
  });
  const name = basename(shownPath).slice(0, 255);
  const inspected = await inspectSharedFile(name, data);
  return storeAgentFile(
    { sessionId: input.sessionId, userId: input.userId, name, path: shownPath },
    inspected,
    data,
  );
};
