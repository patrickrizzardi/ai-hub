import { Marked } from 'marked';
import { Op } from 'sequelize';
import { ARTIFACT_CSP, STATIC_PAGE_CSP } from '../../../../shared/validation/ArtifactCsp';
import { repoRenderOf } from '../../../../shared/validation/RepoRender';
import { isHubFrameKind } from '../../../../shared/validation/Artifact';
import type {
  OutsideOverride,
  ShareMarksSetting,
  SnapshotFrame,
  SnapshotMarks,
} from '../../../../hub-share/snapshot';
import ArtifactMark from '../../../database/models/ArtifactMark';
import ArtifactMarkEdit from '../../../database/models/ArtifactMarkEdit';
import ArtifactShare from '../../../database/models/ArtifactShare';
import { ArtifactError } from '../errors';
import type { StoredFrame } from '../frames';
import { OWNER_ACTOR } from '../markEditing';
import { readRepoLink } from '../repoFrames';

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const policyMeta = (policy: string): string =>
  `<meta http-equiv="Content-Security-Policy" content="${policy}">`;

const bakePolicyIntoHtml = (html: string): string => {
  const doctype = /^\s*<!doctype[^>]*>/iu.exec(html);
  const end = doctype === null ? 0 : doctype[0].length;
  return html.slice(0, end) + policyMeta(ARTIFACT_CSP) + html.slice(end);
};

const SAFE_HREF = /^(https?:|mailto:|#|\/|\.)/iu;

const markdown = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }): string => escapeHtml(text),
  },
  walkTokens: (token): void => {
    if ((token.type === 'link' || token.type === 'image') && !SAFE_HREF.test(token.href)) {
      token.href = '';
    }
  },
});

const PAGE_STYLE = `body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}pre{white-space:pre-wrap;overflow-wrap:anywhere}pre code,code{font-family:ui-monospace,monospace}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:.25rem .5rem}img{max-width:100%}`;

const staticPage = (title: string, body: string): string =>
  `<!doctype html><html><head><meta charset="utf-8">${policyMeta(STATIC_PAGE_CSP)}<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAGE_STYLE}</style></head><body>${body}</body></html>`;

const markdownPage = (title: string, source: string): string =>
  staticPage(title, markdown.parse(source, { async: false }));

const textPage = (title: string, source: string): string =>
  staticPage(title, `<pre>${escapeHtml(source)}</pre>`);

const frozenHtml = (frameId: string, label: string, html: string): SnapshotFrame => ({
  frameId,
  label,
  contentSecurityPolicy: ARTIFACT_CSP,
  html: bakePolicyIntoHtml(html),
});

const frozenStatic = (frameId: string, label: string, html: string): SnapshotFrame => ({
  frameId,
  label,
  contentSecurityPolicy: STATIC_PAGE_CSP,
  html,
});

const freezeFrame = async (userId: number, frame: StoredFrame): Promise<SnapshotFrame | null> => {
  if (isHubFrameKind(frame.kind)) return null;
  if (frame.kind === 'html') return frozenHtml(frame.id, frame.label, frame.content);
  if (frame.kind === 'markdown') {
    return frozenStatic(frame.id, frame.label, markdownPage(frame.label, frame.content));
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
  if (render === 'html') return frozenHtml(frame.id, frame.label, file.content);
  return frozenStatic(
    frame.id,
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

const outsideOverrides = async (linkId: string): Promise<Array<OutsideOverride>> => {
  const share = await ArtifactShare.findOne({ attributes: ['id'], where: { linkId } });
  if (share === null) return [];
  const marks = await ArtifactMark.findAll({ where: { shareId: share.id, source: 'external' } });
  const edits = await ArtifactMarkEdit.findAll({
    where: { markId: { [Op.in]: marks.map((mark) => mark.id) }, applied: true },
  });
  return marks.flatMap((mark) => {
    const history = edits.filter((edit) => edit.markId === mark.id);
    if (mark.submissionId === null || !history.some((edit) => edit.actor === OWNER_ACTOR)) {
      return [];
    }
    return [
      {
        submissionId: mark.submissionId,
        deleted: mark.deletedAt !== null,
        comment: mark.comment,
        shape: mark.shape,
        editedAt: mark.editedAt === null ? null : mark.editedAt.toISOString(),
        editedByOwner: mark.editedByOwner,
        asOf: new Date(Math.max(...history.map((edit) => edit.at.getTime()))).toISOString(),
      },
    ];
  });
};

export const outsideNumbersOf = async (linkId: string): Promise<Record<string, number>> => {
  const share = await ArtifactShare.findOne({ attributes: ['id'], where: { linkId } });
  if (share === null) return {};
  const marks = await ArtifactMark.findAll({
    attributes: ['submissionId', 'number'],
    where: { shareId: share.id, source: 'external' },
  });
  return Object.fromEntries(
    marks.flatMap((mark) => (mark.submissionId === null ? [] : [[mark.submissionId, mark.number]])),
  );
};

export interface MarksToFreeze {
  artifactId: string;
  version: number;
  setting: ShareMarksSetting;
  frames: ReadonlyArray<SnapshotFrame>;
  linkId: string;
}

export const freezeMarks = async ({
  artifactId,
  version,
  setting,
  frames,
  linkId,
}: MarksToFreeze): Promise<SnapshotMarks> => {
  if (setting === 'hidden') return { setting, items: [] };
  const inShare = new Set(frames.map((frame) => frame.frameId));
  const rows = await ArtifactMark.findAll({
    where: { artifactId, version, source: 'owner', deletedAt: { [Op.is]: null } },
    order: [['number', 'ASC']],
  });
  return {
    setting,
    items: rows
      .filter((row) => inShare.has(row.frameId))
      .map((row) => ({
        frameId: row.frameId,
        number: row.number,
        shape: row.shape,
        comment: row.comment,
        elementSelector: row.elementSelector,
        elementSnippet: row.elementSnippet,
      })),
    outside: await outsideOverrides(linkId),
    outsideNumbers: await outsideNumbersOf(linkId),
  };
};
