import { readFile } from 'node:fs/promises';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../../../database/models';
import { ApiExchangesSchema, scoreboardText } from '../../../../shared/validation/ApiExchanges';
import type { ApiExchanges } from '../../../../shared/validation/ApiExchanges';
import type { ArtifactFrameView } from '../../../../shared/validation/Artifact';
import * as v from 'valibot';
import { MAX_SCREENSHOT_RETURNED_BYTES } from '../../browserDriver/limits';
import { isMediaId, mediaPath } from './paths';
import { proofMediaOf } from './read';

export const PROOF_IMAGES_TOTAL_MAX_BYTES = 8 * 1024 * 1024;

export interface ProofImage {
  frameId: string;
  label: string;
  mimeType: string;
  data: string;
}

export interface ProofFrameNotShown {
  frameId: string;
  label: string;
  reason: string;
}

export interface DriveRoute {
  route: string;
  at: string;
}

export interface ProofFramesForAgent {
  images: Array<ProofImage>;
  notShown: Array<ProofFrameNotShown>;
  textByFrameId: Map<string, string>;
}

const megabytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

const parsedExchanges = (text: string): ApiExchanges | null => {
  try {
    const parsed = v.safeParse(ApiExchangesSchema, JSON.parse(text) as unknown);
    return parsed.success ? parsed.output : null;
  } catch {
    return null;
  }
};

const apiExchangesText = async (userId: number, mediaId: string): Promise<string> => {
  const media = isMediaId(mediaId) ? await proofMediaOf(userId, mediaId.toLowerCase()) : null;
  if (media === null) {
    return '(an API drive the hub recorded, NOT shown: its recording is no longer stored)';
  }
  const bytes = await readFile(mediaPath(mediaId)).catch(() => null);
  const parsed = bytes === null ? null : parsedExchanges(bytes.toString('utf8'));
  if (parsed === null) {
    return '(an API drive the hub recorded, NOT shown: its file could not be read)';
  }
  return `(an API drive the hub recorded)\n${scoreboardText(parsed)}`;
};

const IMAGE_SHOWN_TEXT = '(a screenshot the hub recorded; shown as an image below this line)';

/*
 * What an agent gets for the video and screenshot frames of one artifact of `userId`: each
 * screenshot that fits as an image (at most MAX_SCREENSHOT_RETURNED_BYTES each and
 * PROOF_IMAGES_TOTAL_MAX_BYTES together, taken in tab order), and for every frame left out, the
 * reason, so a reader reports it as unchecked. A video cannot be shown to a model; its text says so.
 * Media is read by its owner's id only (proofMediaOf), so another user's frame is never read.
 */
export const proofFramesForAgent = async (
  userId: number,
  frames: ReadonlyArray<ArtifactFrameView>,
): Promise<ProofFramesForAgent> => {
  const result: ProofFramesForAgent = { images: [], notShown: [], textByFrameId: new Map() };
  let shownBytes = 0;
  for (const frame of frames) {
    if (frame.kind === 'video') {
      result.textByFrameId.set(
        frame.id,
        '(a video the hub recorded; an agent cannot view video. Use the screenshots of the same recording and the routes visited)',
      );
      continue;
    }
    if (frame.kind === 'api-exchanges') {
      result.textByFrameId.set(frame.id, await apiExchangesText(userId, frame.content));
      continue;
    }
    if (frame.kind !== 'screenshot') continue;
    const leaveOut = (reason: string): void => {
      result.notShown.push({ frameId: frame.id, label: frame.label, reason });
      result.textByFrameId.set(frame.id, `(a screenshot the hub recorded, NOT shown: ${reason})`);
    };
    const media = isMediaId(frame.content) ? await proofMediaOf(userId, frame.content) : null;
    if (media === null) {
      leaveOut('its recording is no longer stored');
    } else if (media.bytes > MAX_SCREENSHOT_RETURNED_BYTES) {
      leaveOut(
        `${megabytes(media.bytes)} is over the ${megabytes(MAX_SCREENSHOT_RETURNED_BYTES)} an image can be shown at`,
      );
    } else if (shownBytes + media.bytes > PROOF_IMAGES_TOTAL_MAX_BYTES) {
      leaveOut(
        `the ${megabytes(PROOF_IMAGES_TOTAL_MAX_BYTES)} total of images per read was reached`,
      );
    } else {
      const bytes = await readFile(mediaPath(frame.content)).catch(() => null);
      if (bytes === null) {
        leaveOut('its file could not be read');
        continue;
      }
      shownBytes += media.bytes;
      result.images.push({
        frameId: frame.id,
        label: frame.label,
        mimeType: media.mime,
        data: bytes.toString('base64'),
      });
      result.textByFrameId.set(frame.id, IMAGE_SHOWN_TEXT);
    }
  }
  return result;
};

export interface ProofDriveLog {
  kind: 'script' | 'manual';
  routes: Array<DriveRoute>;
  prNumber: number | null;
  prHeadSha: string | null;
}

// The log of the browser drive that recorded `artifactId`, for its owner; null when none did.
export const driveLogOfArtifact = async (
  userId: number,
  artifactId: string,
): Promise<ProofDriveLog | null> => {
  const [row] = await sequelize.query<ProofDriveLog>(
    `SELECT "kind", "routes", "prNumber", "prHeadSha" FROM "browserDrives"
      WHERE "artifactId" = $1 AND "userId" = $2`,
    { bind: [artifactId, userId], type: QueryTypes.SELECT },
  );
  return row ?? null;
};
