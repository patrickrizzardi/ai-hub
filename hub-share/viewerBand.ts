import type { ShareSnapshot } from './snapshot';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const twoDigits = (value: number): string => String(value).padStart(2, '0');

const dayStamp = (at: Date): string =>
  `${WEEKDAYS[at.getUTCDay()] ?? ''} ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''}`;

const longStamp = (at: Date): string =>
  `${dayStamp(at)}, ${twoDigits(at.getUTCHours())}:${twoDigits(at.getUTCMinutes())} UTC`;

const versionWording = (snapshot: ShareSnapshot): string =>
  snapshot.versionMode === 'latest'
    ? `latest (v${snapshot.artifactVersion})`
    : `v${snapshot.artifactVersion}`;

const expiryWording = (snapshot: ShareSnapshot, short: boolean): string => {
  if (snapshot.expiresAt === null) return short ? 'no expiry' : 'never expires';
  const at = new Date(snapshot.expiresAt);
  return short ? `until ${dayStamp(at)}` : `expires ${longStamp(at)}`;
};

const ICON_GLOBE =
  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg>';
const ICON_PEOPLE =
  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="9" cy="8.5" r="3"/><path d="M3 19c.6-3.3 3-4.7 6-4.7s5.4 1.4 6 4.7"/><circle cx="17" cy="9.5" r="2.3"/><path d="M16.5 14.4c2.4 0 4 1.2 4.5 4"/></svg>';

export const BAND_STYLE = `
.band{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;min-height:36px;padding:6px 14px;font-size:12.5px;line-height:1.35;flex:none}
.band b{font-weight:600}
.band .terms{color:var(--prose);min-width:0}
.band .short{display:none}
.band.public{background:rgb(245 165 36/.08);border-bottom:1px solid rgb(245 165 36/.3);box-shadow:inset 0 2px 0 #f5a524}
.band.public .ico,.band.public b{color:#f5a524}
.band.private{background:rgb(79 209 255/.05);border-bottom:1px solid rgb(79 209 255/.16);box-shadow:inset 0 2px 0 var(--acc)}
.band.private .ico,.band.private b{color:var(--acc)}
@media (max-width:639px){.band{min-height:44px;padding:6px 12px}.band .long{display:none}.band .short{display:inline}}
`;

export const shareBand = (snapshot: ShareSnapshot): string => {
  const version = versionWording(snapshot);
  if (snapshot.access === 'public') {
    const adds = snapshot.marks.setting === 'write';
    return `<div class="band public">${ICON_GLOBE}<b>Public</b><span class="terms long">Anyone with the link can open ${version}${adds ? ' and add marks' : ''}, no sign-in · ${expiryWording(snapshot, false)}</span><span class="terms short">Anyone with the link · ${version}${adds ? ' · adds marks' : ''} · ${expiryWording(snapshot, true)}</span></div>`;
  }
  return `<div class="band private">${ICON_PEOPLE}<b>Private</b><span class="terms long">Shared privately: only the people it was sent to can open ${version}, after signing in with their email · ${expiryWording(snapshot, false)}</span><span class="terms short">Invited emails only · ${version} · ${expiryWording(snapshot, true)}</span></div>`;
};
