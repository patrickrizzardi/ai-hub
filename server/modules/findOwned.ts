import type { Attributes, Model, ModelStatic, Transaction, WhereOptions } from 'sequelize';

type OwnedRow = Model & { readonly id: number | string; readonly userId: number | null };

interface OwnedLookup<Row extends OwnedRow> {
  id: Row['id'];
  userId: number;
  transaction?: Transaction;
}

export const findOwned = async <Row extends OwnedRow>(
  model: ModelStatic<Row>,
  { id, userId, transaction }: OwnedLookup<Row>,
  onMissing: () => Error,
): Promise<Row> => {
  const where = { id, userId } as unknown as WhereOptions<Attributes<Row>>;
  const row = await model.findOne(transaction === undefined ? { where } : { where, transaction });
  if (row === null) throw onMissing();
  return row;
};
