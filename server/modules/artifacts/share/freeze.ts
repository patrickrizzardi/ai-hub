import { Marked } from 'marked';
import { ARTIFACT_CSP, STATIC_PAGE_CSP } from '../../../../shared/validation/ArtifactCsp';
import { repoRenderOf } from '../../../../shared/validation/RepoRender';
import { isHubFrameKind } from '../../../../shared/validation/Artifact';
import type { SnapshotFrame } from '../../../../hub-share/snapshot';
import { ArtifactError } from '../errors';
import type { StoredFrame } from '../frames';
import { readRepoLink } from '../repoFrames';

/*
 * Freezing: turns the frames of one artifact version into pages that need nothing from the hub or the repo
 * once written. Every page carries its policy in a <meta> as its first element, so a copy saved off the
 * share keeps it; hub-share also sends the same policy as a header.
 */

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const policyMeta = (policy: string): string =>
  `<meta http-equiv="Content-Security-Policy" content="${policy}">`;

/*
 * The policy goes right after a leading doctype, before anything the agent wrote, as the viewer
 * does (client/src/features/artifacts/logic/reporter.ts guardArtifactHtml): the parser makes the
 * html and head elements itself when it meets the meta.
 */
export const bakePolicyIntoHtml = (html: string): string => {
  const doctype = /^\s*<!doctype[^>]*>/iu.exec(html);
  const end = doctype === null ? 0 : doctype[0].length;
  return html.slice(0, end) + policyMeta(ARTIFACT_CSP) + html.slice(end);
};

const SAFE_HREF = /^(https?:|mailto:|#|\/|\.)/iu;

const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => escapeHtml(text),
  },
  walkTokens: (token) => {
    if ((token.type === 'link' || token.type === 'image') && !SAFE_HREF.test(token.href)) {
      token.href = '';
    }
  },
});

const PAGE_STYLE = `body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}pre{white-space:pre-wrap;overflow-wrap:anywhere}pre code,code{font-family:ui-monospace,monospace}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:.25rem .5rem}img{max-width:100%}`;

const staticPage = (title: string, body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8">${policyMeta(STATIC_PAGE_CSP)}<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body>${body}</body></html>`;

export const markdownPage = (title: string, source: string): string =>
  staticPage(title, markdown.parse(source, { async: false }));

export const textPage = (title: string, source: string): string =>
  staticPage(title, `<pre>${escapeHtml(source)}</pre>`);

const frozenHtml = (label: string, html: string): SnapshotFrame => ({
  label,
  contentSecurityPolicy: ARTIFACT_CSP,
  html: bakePolicyIntoHtml(html),
});

const frozenStatic = (label: string, html: string): SnapshotFrame => ({
  label,
  contentSecurityPolicy: STATIC_PAGE_CSP,
  html,
});

/*
 * One frame as a frozen page, or null for a frame the share leaves out: a proof recording (video,
 * screenshot, api-exchanges) is media the hub keeps for its owner. A repo frame is read now, at its
 * ref's present commit; a file that cannot be read refuses the whole publish naming the frame.
 */
export const freezeFrame = async (
  userId: number,
  frame: StoredFrame,
): Promise<SnapshotFrame | null> => {
  if (isHubFrameKind(frame.kind)) return null;
  if (frame.kind === 'html') return frozenHtml(frame.label, frame.content);
  if (frame.kind === 'markdown') {
    return frozenStatic(frame.label, markdownPage(frame.label, frame.content));
  }
  if (frame.repoLink === null) {
    throw new ArtifactError(`Frame ${JSON.stringify(frame.label)} has no repo link`, 'failed');
  }
  const file = await readRepoLink(userId, frame.repoLink);
  if (file.repo.problem !== null) {
    throw new ArtifactError(
      `Frame ${JSON.stringify(frame.label)} cannot be shared: ${file.repo.problem}`,
      'invalid',
      { issues: [{ path: `frames.${frame.id}`, message: file.repo.problem }] },
    );
  }
  const render = repoRenderOf(frame.repoLink.path);
  if (render === 'html') return frozenHtml(frame.label, file.content);
  return frozenStatic(
    frame.label,
    render === 'markdown'
      ? markdownPage(frame.label, file.content)
      : textPage(frame.label, file.content),
  );
};

export const freezeFrames = async (
  userId: number,
  frames: ReadonlyArray<StoredFrame>,
): Promise<Array<SnapshotFrame>> => {
  const frozen = await Promise.all(frames.map(async (frame) => freezeFrame(userId, frame)));
  const pages = frozen.filter((page): page is SnapshotFrame => page !== null);
  if (pages.length === 0) {
    throw new ArtifactError(
      'Nothing to share: this version has only recordings, which a share leaves out',
      'invalid',
      { issues: [{ path: 'frames', message: 'No page frame at this version' }] },
    );
  }
  return pages;
};
