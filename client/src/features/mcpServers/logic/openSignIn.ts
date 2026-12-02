/*
 * The provider's sign-in opens in a new tab, so the dialog and its state survive. A tab opened after
 * a request has finished is blocked by browsers, so the tab is opened first, empty, in the click
 * that asked for it, and sent to the provider's address once the hub has answered. With the tab
 * blocked anyway, the owner opens it from the Connection row (Open sign-in again), another click.
 */

/** An empty tab that cannot reach back to the dialog (`opener` cleared), or null when blocked. */
export const openBlankTab = (): Window | null => {
  const tab = window.open('', '_blank');
  if (tab !== null) {
    tab.opener = null;
  }
  return tab;
};

/** Only a web address is ever opened: the hub's answer is data, and a `javascript:` one would run. */
const isWebAddress = (address: string): boolean => {
  const protocol = URL.parse(address)?.protocol;
  return protocol === 'https:' || protocol === 'http:';
};

/** Sends the blank tab to the provider; false when the address is not a web address or no tab. */
export const sendTabTo = (tab: Window | null, address: string): boolean => {
  if (tab === null || !isWebAddress(address)) {
    tab?.close();
    return false;
  }
  tab.location.href = address;
  return true;
};

/** Opens the address in a new tab from a click (no request in between). */
export const openSignInTab = (address: string): boolean => {
  if (!isWebAddress(address)) {
    return false;
  }
  window.open(address, '_blank', 'noopener');
  return true;
};
