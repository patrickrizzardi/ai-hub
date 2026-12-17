import { expect, test } from 'bun:test';

import fc from 'fast-check';

import { assertProperty } from '@shared/utils/assertProperty';
import type { SessionFile } from '@shared/validation/SessionFile';
import type { SessionImage } from '@shared/validation/SessionImage';
import { UPLOAD_CHUNK_BYTES } from '@shared/validation/SessionImage';

import type { Attachment, UploadEvent, UploadPhase } from './upload';
import { admit, nextChunk, readyToSend, refusalOf, sendHold, uploadStep } from './upload';

const image = { id: 'i1' } as SessionImage;
const file = { id: 'f1' } as SessionFile;
const uploading: UploadPhase = { kind: 'uploading', uploadId: 'u1', received: 1024 };
const failed: UploadPhase = { kind: 'failed', uploadId: 'u1', received: 1024, message: 'x' };
const done: UploadPhase = { kind: 'done', image };

const received = fc.nat(10_000_000);
const text = fc.constantFrom('x', 'This image could not be read.');
const phases = fc.oneof<Array<fc.Arbitrary<UploadPhase>>>(
  fc.constant({ kind: 'queued' }),
  fc.record({
    kind: fc.constant('uploading' as const),
    uploadId: fc.constantFrom('u1', 'u2', null),
    received,
  }),
  fc.constantFrom<UploadPhase>(done, { kind: 'done', file }),
  fc.record({
    kind: fc.constant('failed' as const),
    uploadId: fc.constantFrom('u1', 'u2', null),
    received,
    message: text,
  }),
  fc.record({ kind: fc.constant('refused' as const), reason: text }),
);
const events = fc.oneof<Array<fc.Arbitrary<UploadEvent>>>(
  fc.record({
    type: fc.constant('started' as const),
    uploadId: fc.constantFrom('u1', 'u2'),
    received,
  }),
  fc.record({ type: fc.constant('chunk' as const), received }),
  fc.record({ type: fc.constant('synced' as const), received }),
  fc.constantFrom<UploadEvent>({ type: 'finished', image }, { type: 'finished', file }),
  fc.record({ type: fc.constant('broke' as const), message: text }),
  fc.record({ type: fc.constant('refused' as const), reason: text }),
  fc.constant({ type: 'retry' }),
);

// Bug: a late answer moves an image backwards (a finished one becomes refused or uploading again), a retry
// restarts from byte 0 instead of the server's offset, a 409's offset is ignored, or a broken upload loses
// where it got to. Tier: High (state machine).
test('High: an upload moved backwards by a late answer, restarted from byte 0 on retry, losing its offset on a break, or finished without a finish', () => {
  assertProperty(
    fc.property(phases, events, (phase, event) => {
      const after = uploadStep(phase, event);
      if (phase.kind === 'done') return after === phase;
      if (phase.kind === 'refused') {
        return event.type === 'refused' ? after.kind === 'refused' : after === phase;
      }
      if (after.kind === 'done' && event.type !== 'finished') return false;
      if (event.type === 'refused') return after.kind === 'refused';
      if (event.type === 'finished') {
        return phase.kind === 'failed' ? after === phase : after.kind === 'done';
      }
      switch (phase.kind) {
        case 'queued':
          if (event.type === 'started') {
            return (
              after.kind === 'uploading' &&
              after.uploadId === event.uploadId &&
              after.received === event.received
            );
          }
          if (event.type === 'broke') {
            return (
              after.kind === 'failed' &&
              after.uploadId === null &&
              after.received === 0 &&
              after.message === event.message
            );
          }
          return after === phase;
        case 'uploading':
          if (event.type === 'started') {
            return (
              after.kind === 'uploading' &&
              after.uploadId === event.uploadId &&
              after.received === event.received
            );
          }
          if (event.type === 'chunk' || event.type === 'synced') {
            return (
              after.kind === 'uploading' &&
              after.uploadId === phase.uploadId &&
              after.received === event.received
            );
          }
          if (event.type === 'broke') {
            return (
              after.kind === 'failed' &&
              after.uploadId === phase.uploadId &&
              after.received === phase.received &&
              after.message === event.message
            );
          }
          return after === phase;
        case 'failed':
          if (event.type === 'retry') {
            return (
              after.kind === 'uploading' &&
              after.uploadId === phase.uploadId &&
              after.received === phase.received
            );
          }
          return after === phase;
        default:
          return false;
      }
    }),
  );
});

// Bug: the last chunk runs past the file, an empty tail sends a zero-byte chunk, or a finished upload asks
// for one more chunk. Tier: High (the resumable protocol's offsets).
test.each([
  { received: 0, bytes: 10, chunk: { start: 0, end: 10 } },
  { received: 0, bytes: UPLOAD_CHUNK_BYTES * 2 + 1, chunk: { start: 0, end: UPLOAD_CHUNK_BYTES } },
  {
    received: UPLOAD_CHUNK_BYTES * 2,
    bytes: UPLOAD_CHUNK_BYTES * 2 + 1,
    chunk: { start: UPLOAD_CHUNK_BYTES * 2, end: UPLOAD_CHUNK_BYTES * 2 + 1 },
  },
  { received: 10, bytes: 10, chunk: null },
])('from $received of $bytes the next chunk is $chunk', ({ received, bytes, chunk }) => {
  expect(nextChunk(received, bytes)).toEqual(chunk);
});

// Bug: an SVG, a HEIC or an 11 MB file is sent to the hub instead of being refused at its chip with the
// reason, or a valid PNG is refused. Tier: High (untrusted input).
test.each([
  { file: { name: 'a.png', type: 'image/png', size: 1000 }, reason: null },
  { file: { name: 'a.webp', type: 'image/webp', size: 10 * 1024 * 1024 }, reason: null },
  {
    file: { name: 'whiteboard-raw.heic', type: '', size: 1000 },
    reason: 'HEIC can’t be attached.',
  },
  {
    file: { name: 'logo.svg', type: 'image/svg+xml', size: 1000 },
    reason: 'SVG can’t be attached.',
  },
  {
    file: { name: 'big.png', type: 'image/png', size: 14.2 * 1024 * 1024 },
    reason: '14.2 MB. The limit is 10 MB.',
  },
  { file: { name: 'empty.png', type: 'image/png', size: 0 }, reason: 'This file is empty.' },
  { file: { name: 'contract.pdf', type: 'application/pdf', size: 20 * 1024 * 1024 }, reason: null },
  // a browser names .md, .ts and .csv inconsistently, or not at all: the extension decides
  { file: { name: 'runbook.md', type: '', size: 9 * 1024 }, reason: null },
  { file: { name: 'SessionImages.tsx', type: 'video/mp2t', size: 256 * 1024 }, reason: null },
  { file: { name: 'roadmap.pptx', type: '', size: 6.3 * 1024 * 1024 }, reason: null },
  {
    file: { name: 'site-survey-scans.pdf', type: 'application/pdf', size: 84.6 * 1024 * 1024 },
    reason: '84.6 MB. The limit is 20 MB.',
  },
  {
    file: { name: 'usage-export.csv', type: 'text/csv', size: 412 * 1024 },
    reason: '412 KB. The limit is 256 KB.',
  },
  {
    file: { name: 'budget.xlsx', type: '', size: 21 * 1024 * 1024 },
    reason: '21.0 MB. The limit is 20 MB.',
  },
  {
    file: { name: 'repo-snapshot.zip', type: 'application/zip', size: 5 },
    reason: 'ZIP can’t be attached.',
  },
  { file: { name: 'old-report.doc', type: '', size: 5 }, reason: 'DOC can’t be attached.' },
  { file: { name: 'Makefile', type: '', size: 5 }, reason: 'This file can’t be attached.' },
  { file: { name: 'notes.txt', type: 'text/plain', size: 0 }, reason: 'This file is empty.' },
])('$file.name is refused with $reason', ({ file, reason }) => {
  expect(refusalOf(file)).toBe(reason);
});

let keys = 0;
const attachment = (phase: UploadPhase): Attachment => {
  keys += 1;
  return { key: `k${keys}`, name: 'a.png', bytes: 10, mime: 'image/png', phase };
};
const png = { name: 'b.png', type: 'image/png', size: 10 };
const svg = { name: 'c.svg', type: 'image/svg+xml', size: 10 };

// Bug: a message carries a ninth attachment because images and files are counted apart, or a refused
// file takes one of the eight places. Tier: High (a limit on untrusted input).
test('the eighth attachment fits, the ninth is turned away, and a refused file never takes a place', () => {
  const pdf = { name: 'c.pdf', type: 'application/pdf', size: 10 };
  const seven = [
    ...Array.from({ length: 4 }, () => attachment(done)),
    ...Array.from({ length: 3 }, () => attachment({ kind: 'done', file })),
  ];
  const withRefused = [...seven, attachment({ kind: 'refused', reason: 'no' })];
  expect(admit(withRefused, [pdf, svg, png])).toEqual({ admitted: [pdf, svg], turnedAway: 1 });
});

// Bug: a finished file upload is stored as an image (or the reverse), so the send names it under the
// wrong list and the hub refuses the message. Tier: High (the send's two lists).
test('a finished upload keeps what it became, and the send carries images and files apart', () => {
  expect(uploadStep(uploading, { type: 'finished', file })).toEqual({ kind: 'done', file });
  expect(uploadStep(uploading, { type: 'finished', image })).toEqual({ kind: 'done', image });
  const box = [
    attachment({ kind: 'done', file }),
    attachment(done),
    attachment({ kind: 'refused', reason: 'no' }),
  ];
  expect(readyToSend(box)).toEqual({ images: [image], files: [file] });
});

// Bug: Send goes while an image is still uploading or has broken, so the message leaves without it; or a
// refused chip holds Send forever. Tier: High (the send gate's state machine).
test.each([
  { name: 'finished', phases: [done], hold: null },
  {
    name: 'finished and refused',
    phases: [done, { kind: 'refused', reason: 'no' } as const],
    hold: null,
  },
  { name: 'one uploading', phases: [done, uploading], hold: 'Waiting for 1 upload to finish' },
  {
    name: 'queued and uploading',
    phases: [{ kind: 'queued' } as const, uploading],
    hold: 'Waiting for 2 uploads to finish',
  },
  { name: 'broken', phases: [failed], hold: '1 upload stopped. Retry or remove it to send.' },
])('$name holds Send with $hold', ({ phases, hold }) => {
  expect(sendHold(phases.map(attachment))).toBe(hold);
});
