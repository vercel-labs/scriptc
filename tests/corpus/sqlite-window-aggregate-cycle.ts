// A database and a statement in a cycle are freed by the cycle collector in
// no particular order. Finalizing the statement runs SQLite's xFinal for a
// window aggregate the program abandoned mid-iteration; that callback reads
// its registration's database. The database's teardown therefore finalizes
// its live statements while it is still valid.
import { DatabaseSync } from "node:sqlite";

function make(): void {
  let db: any = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE w (x)");
  db.exec("INSERT INTO w VALUES (1), (2), (3), (4)");
  db.aggregate("sumwin", {
    start: 0,
    step: (acc: number, value: number) => acc + value,
    inverse: (acc: number, value: number) => acc - value,
  });
  let stmt: any = db.prepare(
    "SELECT sumwin(x) OVER (ORDER BY x ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS s FROM w",
  );
  const iterator: any = stmt.iterate();
  iterator.next();
  db.cache = stmt;
  stmt = null;
  db = null;
  for (let i = 0; i < 200000; i++) {
    const value = { i };
    if (value.i < 0) console.log(value);
  }
}
make();
await new Promise((resolve) => setTimeout(resolve, 0));
console.log("survived");
