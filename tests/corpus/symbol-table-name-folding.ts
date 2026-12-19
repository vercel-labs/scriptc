class Table {
  static readonly Symbol = {
    Name: Symbol.for("scriptc:dr:Name"),
    Schema: Symbol.for("scriptc:dr:Schema"),
  };
}
class PgTable extends Table {
  [Table.Symbol.Name] = "users";
}
class Other {
  [PgTable.Symbol.Schema] = "public";
  [Table.Symbol.Name] = "other";
}
const p = new PgTable() as any;
const o = new Other() as any;
console.log(p[Table.Symbol.Name], o[PgTable.Symbol.Schema], o[Table.Symbol.Name]);
console.log(Object.keys(p).length, Object.keys(o).length);
