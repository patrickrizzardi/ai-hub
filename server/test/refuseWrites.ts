interface RefusedWrite {
  name: string;
  table: string;
  when: string;
  message: string;
}

export const refuseUpdates = async ({
  name,
  table,
  when,
  message,
}: RefusedWrite): Promise<() => Promise<void>> => {
  const { sequelize } = await import('../database/models');
  await sequelize.query(
    `CREATE FUNCTION "${name}"() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION '${message}'; END $$`,
  );
  await sequelize.query(
    `CREATE TRIGGER "${name}" BEFORE UPDATE ON "${table}"
       FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION "${name}"()`,
  );
  return async () => {
    await sequelize.query(`DROP TRIGGER "${name}" ON "${table}"`);
    await sequelize.query(`DROP FUNCTION "${name}"()`);
  };
};
