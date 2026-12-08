import { expect, test } from 'bun:test';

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

// Bug: a late answer moves an image backwards (a finished one becomes refused or uploading again), a retry
// restarts from byte 0 instead of the server's offset, or a 409's offset is ignored. Tier: High (state machine).
test.each<{ name: string; from: UploadPhase; event: UploadEvent; to: UploadPhase }>([
  {
    name: 'a started upload sends from the offset the server gave',
    from: { kind: 'queued' },
    event: { type: 'started', uploadId: 'u1', received: 0 },
    to: { kind: 'uploading', uploadId: 'u1', received: 0 },
  },
  {
    name: 'a 409 moves the offset to the server’s',
    from: uploading,
    event: { type: 'synced', received: 512 },
    to: { ...uploading, received: 512 },
  },
  {
    name: 'a broken upload keeps where it got to',
    from: uploading,
    event: { type: 'broke', message: 'x' },
    to: failed,
  },
  {
    name: 'a retry resumes from that point, not from 0',
    from: failed,
    event: { type: 'retry' },
    to: uploading,
  },
  {
    name: 'a finished image stays finished on a late refusal',
    from: done,
    event: { type: 'refused', reason: 'no' },
    to: done,
  },
  {
    name: 'a failed upload ignores a late chunk',
    from: failed,
    event: { type: 'chunk', received: 4096 },
    to: failed,
  },
  {
    name: 'an upload the server refuses mid-way is refused, not left uploading',
    from: uploading,
    event: { type: 'refused', reason: 'This image could not be read.' },
    to: { kind: 'refused', reason: 'This image could not be read.' },
  },
  {
    name: 'an upload refused before it started is refused',
    from: { kind: 'queued' },
    event: { type: 'refused', reason: 'no' },
    to: { kind: 'refused', reason: 'no' },
  },
  {
    name: 'an upload that never started fails with nothing to resume',
    from: { kind: 'queued' },
    event: { type: 'broke', message: 'x' },
    to: { kind: 'failed', uploadId: null, received: 0, message: 'x' },
  },
])('$name', ({ from, event, to }) => {
  expect(uploadStep(from, event)).toEqual(to);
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
