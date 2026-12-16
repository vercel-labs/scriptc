import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE t(v); INSERT INTO t VALUES (2),(1),(3)");
const stmt = db.prepare("SELECT * FROM t ORDER BY v");
const bind = db.prepare("SELECT length(?) AS n");

// The Node 24 oracle executes the same queries. Node 26 and scriptc also
// expose the counters. Memory usage and VM steps vary by SQLite build.
const counters = typeof stmt.stat === "function";
if (counters) assert.equal(stmt.stat("run"), 0);
console.log(stmt.all().map(row => row.v).join(","));
if (counters) {
  assert.equal(stmt.stat("run"), 1);
  assert.equal(stmt.stat("sort"), 1);
  assert.equal(stmt.stat("reprepare"), 0);
  assert.ok(stmt.stat("vmStep") > 0);
  assert.ok(stmt.stat("fullscanStep") > 0);
  assert.equal(stmt.stat("autoindex"), 0);
  assert.equal(stmt.stat("filterMiss"), 0);
  assert.equal(stmt.stat("filterHit"), 0);
}
db.exec("ALTER TABLE t ADD COLUMN extra");
console.log(stmt.all().length);
const empty = counters ? bind.stat("memused") : 0;
console.log(bind.get(new Uint8Array(65536)).n);
if (counters) {
  assert.ok(empty > 0);
  assert.ok(bind.stat("memused") >= empty + 65536);
  assert.equal(stmt.stat("reprepare"), 1);
  assert.ok(stmt.stat("run") >= 2);
  const bytes = stmt.stat("memused");
  stmt.resetStats();
  assert.equal(stmt.stat("memused"), bytes);
  assert.equal(stmt.stat("run"), 0);
  assert.equal(stmt.stat("reprepare"), 0);
  assert.equal(stmt.stat("sort"), 0);
  assert.equal(stmt.stat("fullscanStep"), 0);
  assert.equal(stmt.stat("vmStep"), 0);
  assert.throws(() => stmt.stat(), { code: "ERR_INVALID_ARG_TYPE" });
  assert.throws(() => stmt.stat(null), { code: "ERR_INVALID_ARG_TYPE" });
  assert.throws(() => stmt.stat("RUN"), { code: "ERR_INVALID_ARG_VALUE" });
  assert.throws(() => stmt.stat("run\u0000"), { code: "ERR_INVALID_ARG_VALUE" });
}
bind.close();
stmt.close();
if (counters) {
  assert.throws(() => stmt.stat("run"), { code: "ERR_INVALID_STATE" });
  assert.throws(() => stmt.resetStats(), { code: "ERR_INVALID_STATE" });
}
db.close();
