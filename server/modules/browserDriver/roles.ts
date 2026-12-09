import type { Page } from 'playwright-core';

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
