import type { Page } from 'playwright-core';

/*
 * The accessible roles an agent can click or type into by name: the interactive ones. A role is
 * Playwright's own role name, so `Page['getByRole']` takes each as it is.
 */

export const DRIVE_ROLES = [
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'listbox',
  'option',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'slider',
  'spinbutton',
  'treeitem',
  'row',
  'cell',
  'gridcell',
  'heading',
  'img',
  'dialog',
] as const satisfies ReadonlyArray<Parameters<Page['getByRole']>[0]>;

export type DriveRole = (typeof DRIVE_ROLES)[number];
