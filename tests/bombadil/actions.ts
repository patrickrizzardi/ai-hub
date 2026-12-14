import { branch, isAction, leaf } from '@antithesishq/bombadil/actions';
import type { Fingerprint } from '@antithesishq/bombadil/browser';
import { actions, extract, weighted } from '@antithesishq/bombadil/browser';
import {
  clicks,
  inputs,
  navigation,
  scroll,
} from '@antithesishq/bombadil/browser/defaults/actions';
import { networkIsQuiet, pageIsBlank } from './page-facts.ts';
import { selectPopupGuardInstalled } from './select-popup-guard.ts';
import { DESTRUCTIVE_NAME_PATTERN } from './project.ts';

const READY_WEIGHT = 65_535;

const focusedControlIsDestructive = extract((state) => {
  const focused = state.document.activeElement;
  const name = focused?.getAttribute('aria-label') ?? focused?.textContent ?? '';
  return DESTRUCTIVE_NAME_PATTERN.test(name);
});

const focusedControlIsSelect = extract(
  (state) => state.document.activeElement?.tagName === 'SELECT',
);

const selectLabelTexts = extract((state) =>
  [...state.document.querySelectorAll('label')]
    .filter((label) => label.control?.tagName === 'SELECT')
    .map((label) => label.textContent.trim()),
);

const opensNativeSelectPopup = (fingerprint: Fingerprint): boolean =>
  fingerprint.tag === 'select' ||
  (fingerprint.tag === 'label' &&
    selectLabelTexts.current.includes((fingerprint.textContent ?? '').trim()));

const safeClicks = clicks.filter((action) => {
  if (!isAction(action, 'Click')) {
    return true;
  }
  const { fingerprint } = action.Click;
  const { accessibleName, textContent } = fingerprint;
  return (
    !DESTRUCTIVE_NAME_PATTERN.test(accessibleName ?? textContent ?? '') &&
    !opensNativeSelectPopup(fingerprint)
  );
});

const exploration = weighted([
  [100, safeClicks],
  [100, inputs.when(() => !focusedControlIsDestructive.current && !focusedControlIsSelect.current)],
  [50, scroll],
  [5, navigation.filter((action) => action !== 'Reload')],
]);

export const explorationActions = actions(() => {
  const pageIsReady =
    !pageIsBlank.current && networkIsQuiet.current && selectPopupGuardInstalled.current;
  return branch([
    [pageIsReady ? READY_WEIGHT : 1, exploration.generate()],
    [pageIsReady ? 1 : READY_WEIGHT, leaf('Wait')],
  ]);
});
