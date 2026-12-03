export interface ComboboxOption {
  readonly value: string;
  readonly label: string;
  /** Right-aligned context, such as where a role is used. */
  readonly detail?: string;
  /**
   * Set for an option that is listed but cannot be picked yet (a project still cloning): `note`
   * is the small tag in the detail's place and `tip` says why, on hover and focus.
   */
  readonly unavailable?: { readonly note: string; readonly tip: string };
}

export type ComboboxRow =
  | { readonly kind: 'option'; readonly option: ComboboxOption }
  | { readonly kind: 'create'; readonly name: string };

/**
 * The rows a combobox lists for what has been typed: every option whose label contains it, then a
 * "create" row for the typed name. The create row is offered only when `canCreate` is set, the
 * name is not blank, and no option already has that name in any letter case, so a typo or a
 * different capitalisation can never add a second spelling of an existing one. `nameKey` is what
 * makes two names one (letter case by default); a caller whose names also collapse inner spaces
 * passes its own.
 */
export const comboboxRows = (
  options: ReadonlyArray<ComboboxOption>,
  query: string,
  canCreate: boolean,
  nameKey: (name: string) => string = (name) => name.toLowerCase(),
): Array<ComboboxRow> => {
  const name = query.trim();
  const needle = name.toLowerCase();
  const rows: Array<ComboboxRow> = options
    .filter((option) => option.label.toLowerCase().includes(needle))
    .map((option) => ({ kind: 'option', option }));
  const exists = options.some((option) => nameKey(option.label) === nameKey(name));
  if (canCreate && name !== '' && !exists) {
    rows.push({ kind: 'create', name });
  }
  return rows;
};
