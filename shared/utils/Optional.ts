// T with the keys K made optional. The same definition Sequelize ships as `Optional`, kept here so
// the shared types do not depend on the ORM: a model's creation attributes are its attributes
// minus the columns the database fills in.
export type Optional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
