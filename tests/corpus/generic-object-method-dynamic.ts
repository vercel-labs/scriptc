// A generic object-literal method is one runtime function. When its object
// crosses the checked-dynamic boundary, the method crosses with it instead
// of disappearing or enforcing a concrete static argument layout.
interface Query {
  sql: string;
  parameters: readonly unknown[];
}
interface Result<R> {
  rows: R[];
}
interface Connection {
  execute<R>(query: Query): Promise<Result<R>>;
}
const connection: Connection = {
  async execute<R>(query: Query): Promise<Result<R>> {
    return { rows: [query.sql] as R[] };
  },
};
function identity(value: any): any {
  return value;
}
const dynamicConnection = identity(connection);
const result = await dynamicConnection.execute({ sql: "select", parameters: [] });
console.log(typeof dynamicConnection.execute, result.rows[0]);
