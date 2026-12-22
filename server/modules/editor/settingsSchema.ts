// cspell:words Abyss Kimbie Monokai Quietlight Solarized Seti openvscode

import type { SettingValue } from './settings';

type Check = (value: unknown) => boolean;

const isBoolean: Check = (value) => typeof value === 'boolean';

const oneOf =
  (choices: ReadonlyArray<string>): Check =>
  (value) =>
    typeof value === 'string' && choices.includes(value);

const numberIn =
  (min: number, max: number, whole: boolean): Check =>
  (value) =>
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max &&
    (!whole || Number.isInteger(value));

const anyOf =
  (...checks: Array<Check>): Check =>
  (value) =>
    checks.some((check) => check(value));

const MAX_FONT_FAMILY = 200;
const FONT_FAMILY_PATTERN = /^[A-Za-z0-9 ,'"_.-]+$/;
const isFontFamily: Check = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= MAX_FONT_FAMILY &&
  FONT_FAMILY_PATTERN.test(value);

const BUILT_IN_COLOR_THEMES: ReadonlyArray<string> = [
  'Default Dark Modern',
  'Default Light Modern',
  'Default Dark+',
  'Default Light+',
  'Visual Studio Dark',
  'Visual Studio Light',
  'Default High Contrast',
  'Default High Contrast Light',
  'Experimental Dark',
  'Experimental Light',
  'Abyss',
  'Kimbie Dark',
  'Monokai',
  'Monokai Dimmed',
  'Quiet Light',
  'Red',
  'Solarized Dark',
  'Solarized Light',
  'Tomorrow Night Blue',
];

const isColorTheme = oneOf(BUILT_IN_COLOR_THEMES);

const SCHEMA: Readonly<Record<string, Check>> = {
  'workbench.colorTheme': isColorTheme,
  'workbench.iconTheme': oneOf(['vs-seti', 'vs-minimal']),
  'workbench.productIconTheme': oneOf(['Default']),
  'workbench.preferredDarkColorTheme': isColorTheme,
  'workbench.preferredLightColorTheme': isColorTheme,
  'workbench.preferredHighContrastColorTheme': isColorTheme,
  'workbench.preferredHighContrastLightColorTheme': isColorTheme,
  'window.autoDetectColorScheme': isBoolean,
  'window.zoomLevel': numberIn(-8, 9, false),
  'editor.fontSize': numberIn(6, 100, false),
  'editor.fontFamily': isFontFamily,
  'editor.fontLigatures': isBoolean,
  'editor.fontWeight': anyOf(
    oneOf(['normal', 'bold', '100', '200', '300', '400', '500', '600', '700', '800', '900']),
    numberIn(1, 1000, true),
  ),
  'editor.lineHeight': numberIn(0, 150, false),
  'editor.tabSize': numberIn(1, 16, true),
  'editor.insertSpaces': isBoolean,
  'editor.wordWrap': oneOf(['off', 'on', 'wordWrapColumn', 'bounded']),
  'editor.minimap.enabled': isBoolean,
  'editor.renderWhitespace': oneOf(['none', 'boundary', 'selection', 'trailing', 'all']),
  'editor.lineNumbers': oneOf(['on', 'off', 'relative', 'interval']),
  'editor.bracketPairColorization.enabled': isBoolean,
  'editor.cursorStyle': oneOf([
    'line',
    'block',
    'underline',
    'line-thin',
    'block-outline',
    'underline-thin',
  ]),
  'editor.cursorBlinking': oneOf(['blink', 'smooth', 'phase', 'expand', 'solid']),
  'editor.smoothScrolling': isBoolean,
  'files.autoSave': oneOf(['off', 'afterDelay', 'onFocusChange', 'onWindowChange']),
  'files.autoSaveDelay': numberIn(100, 600_000, true),
  'files.trimTrailingWhitespace': isBoolean,
  'files.insertFinalNewline': isBoolean,
  'terminal.integrated.fontSize': numberIn(6, 100, false),
  'terminal.integrated.fontFamily': isFontFamily,
  'explorer.compactFolders': isBoolean,
};

export const isAllowedSetting = (name: string, value: unknown): value is SettingValue =>
  Object.hasOwn(SCHEMA, name) && (SCHEMA[name]?.(value) ?? false);
