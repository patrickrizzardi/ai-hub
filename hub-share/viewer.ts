import type { ShareSnapshot } from './snapshot';

export const VIEWER_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'";
export const DEAD_LINK_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'";

const LABEL_SEPARATOR = ' — ';
const LETTER_LABEL = /^([A-Z]):\s*(.*)$/u;

export const htmlEscape = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

interface SplitLabels {
  lead: string;
  names: Array<string>;
}

export const splitLabels = (labels: ReadonlyArray<string>): SplitLabels => {
  const [first] = labels;
  const dash = first?.indexOf(LABEL_SEPARATOR) ?? -1;
  if (first === undefined || labels.length < 2 || dash < 0) return { lead: '', names: [...labels] };
  const prefix = first.slice(0, dash + LABEL_SEPARATOR.length);
  if (!labels.every((label) => label.startsWith(prefix))) return { lead: '', names: [...labels] };
  return { lead: prefix.trim(), names: labels.map((label) => label.slice(prefix.length)) };
};

const ICON_LOCK =
  '<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></g></svg>';
const ICON_BROKEN_LINK =
  '<svg class="ico big" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.8 9.2a2.8 2.8 0 0 0 4 0l2.2-2.2a2.8 2.8 0 0 0-4-4"/><path d="M9.2 6.8a2.8 2.8 0 0 0-4 0L3 9a2.8 2.8 0 0 0 4 4"/><path d="M2 2l12 12"/></g></svg>';

const BASE_STYLE = `
:root{--bg:#0a0b0d;--region:#0c0d0f;--rail:#0e1013;--hover:#1c2025;--line-solid:#1f2328;--fg:#eceef0;--prose:#c3c8ce;--dim:#8b9199;--acc:#4fd1ff}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.45 'Geist',-apple-system,'Segoe UI',Arial,sans-serif;-webkit-font-smoothing:antialiased}
.mono{font-family:'Geist Mono',ui-monospace,monospace}
a{color:inherit;text-decoration:none}
a:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.ico{width:14px;height:14px;flex:none;display:inline-block;vertical-align:-2px}
`;

const VIEWER_STYLE = `${BASE_STYLE}
body{display:flex;flex-direction:column;height:100vh;height:100dvh}
.bar{display:flex;align-items:center;gap:12px;min-height:44px;padding:0 16px;background:var(--rail);border-bottom:1px solid var(--line-solid);flex:none}
.ttl{font-weight:600;font-size:14px;min-width:0;overflow-wrap:anywhere;line-height:1.25;margin:0}
.sp{flex:1}
.ro{display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--dim);white-space:nowrap}
.tabs{display:flex;gap:2px;padding:0 12px;background:var(--rail);border-bottom:1px solid var(--line-solid);overflow-x:auto;scrollbar-width:thin;flex:none}
.tabs .t{height:40px;padding:0 14px;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;color:var(--dim);font-size:13px}
.tabs .t.on{color:var(--fg);background:var(--hover);box-shadow:inset 0 -2px 0 var(--acc)}
.tabs .t:hover{color:var(--fg)}
.tabs .t b{font-family:'Geist Mono',ui-monospace,monospace;font-weight:500}
.tabs .lead{align-self:center;color:var(--dim);font-size:12.5px;white-space:nowrap;margin-right:6px}
iframe{flex:1;min-height:0;width:100%;border:0;background:var(--region)}
@media (max-width:700px){.bar{padding:8px 12px;align-items:flex-start;flex-wrap:wrap;min-height:48px}.tabs .t{height:44px}.tabs .lead{display:none}}
`;

const DEAD_STYLE = `${BASE_STYLE}
body{min-height:100vh;display:grid;grid-template-columns:minmax(0,400px);justify-content:center;align-items:center;padding:40px 16px;background:var(--region)}
.card{background:var(--rail);border:1px solid var(--line-solid);border-radius:3px;padding:24px;display:flex;flex-direction:column;gap:14px;align-items:flex-start}
.card h1{margin:0;font-size:18px;line-height:1.25}
.card p{margin:0;color:var(--prose);font-size:13px;line-height:1.55}
.ico.big{width:16px;height:16px;color:var(--dim)}
`;

const page = (title: string, style: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${htmlEscape(title)}</title><style>${style}</style></head><body>${body}</body></html>`;

const tabLabel = (name: string): string => {
  const match = LETTER_LABEL.exec(name);
  return match === null
    ? htmlEscape(name)
    : `<b>${htmlEscape(match[1] ?? '')}</b> ${htmlEscape(match[2] ?? '')}`;
};

const frameTabs = (snapshot: ShareSnapshot, prefix: string, frameNumber: number): string => {
  if (snapshot.frames.length < 2) return '';
  const { lead, names } = splitLabels(snapshot.frames.map((frame) => frame.label));
  const links = names
    .map((name, position) => {
      const current = position + 1 === frameNumber;
      return `<a class="t${current ? ' on' : ''}"${current ? ' aria-current="page"' : ''} href="/${prefix}/${snapshot.linkId}/${position + 1}">${tabLabel(name)}</a>`;
    })
    .join('');
  return `<nav class="tabs" aria-label="Pages">${lead === '' ? '' : `<span class="lead">${htmlEscape(lead)}</span>`}${links}</nav>`;
};

export const viewerPage = (
  snapshot: ShareSnapshot,
  prefix: string,
  frameNumber: number,
): string => {
  const frame = snapshot.frames[frameNumber - 1];
  const frameTitle = frame === undefined ? snapshot.title : frame.label;
  return page(
    snapshot.title,
    VIEWER_STYLE,
    `<header class="bar"><h1 class="ttl">${htmlEscape(snapshot.title)}</h1><span class="sp"></span><span class="ro">${ICON_LOCK} View only</span></header>${frameTabs(snapshot, prefix, frameNumber)}<iframe title="${htmlEscape(frameTitle)}" sandbox="allow-scripts" src="/${prefix}/${snapshot.linkId}/${frameNumber}/frame"></iframe>`,
  );
};

export const deadLinkPage = (): string =>
  page(
    'This link doesn’t work',
    DEAD_STYLE,
    `<main class="card">${ICON_BROKEN_LINK}<h1>This link doesn’t work</h1><p>It may have expired, been revoked, or been copied wrong. Ask the person who sent it for a new link.</p></main>`,
  );
