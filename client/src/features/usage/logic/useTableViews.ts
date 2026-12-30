import { useState } from 'react';

import type { ColumnChoice, TableView } from './tableColumns';
import { freshView } from './tableColumns';
import type { Picked } from './usePickedRow';

export interface TableViews {
  readonly view: (id: string) => TableView;
  readonly setView: (id: string, change: Partial<TableView>) => void;
  readonly choice: (id: string) => ColumnChoice;
  readonly setChoice: (id: string, choice: ColumnChoice) => void;
}

export interface TableState {
  readonly view: TableView;
  readonly onView: (change: Partial<TableView>) => void;
  readonly choice: ColumnChoice;
  readonly onChoice: (choice: ColumnChoice) => void;
  readonly selectedKey: string | null;
}

export const tableState = (tables: TableViews, picked: Picked | null, id: string): TableState => ({
  view: tables.view(id),
  onView: (change: Partial<TableView>): void => tables.setView(id, change),
  choice: tables.choice(id),
  onChoice: (choice: ColumnChoice): void => tables.setChoice(id, choice),
  selectedKey: picked?.table === id ? picked.key : null,
});

export const useTableViews = (): TableViews => {
  const [views, setViews] = useState<ReadonlyMap<string, TableView>>(new Map());
  const [choices, setChoices] = useState<ReadonlyMap<string, ColumnChoice>>(new Map());
  return {
    view: (id) => views.get(id) ?? freshView,
    setView: (id, change) =>
      setViews((held) => new Map(held).set(id, { ...(held.get(id) ?? freshView), ...change })),
    choice: (id) => choices.get(id) ?? {},
    setChoice: (id, choice) => setChoices((held) => new Map(held).set(id, choice)),
  };
};
