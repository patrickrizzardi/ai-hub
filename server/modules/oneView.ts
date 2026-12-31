export const oneView = async <Row, View>(
  viewsOf: (rows: Array<Row>) => Promise<Array<View>>,
  row: Row,
  onMissing: () => Error,
): Promise<View> => {
  const [view] = await viewsOf([row]);
  if (view === undefined) throw onMissing();
  return view;
};
