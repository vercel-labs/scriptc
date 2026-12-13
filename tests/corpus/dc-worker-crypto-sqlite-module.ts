import * as crypto from "node:crypto";
import * as dc from "node:diagnostics_channel";
import { DatabaseSync } from "node:sqlite";
import { Worker, isMainThread, parentPort } from "node:worker_threads";

const mainThread = isMainThread;

let published: Worker | null = null;
const workerKeys: string[] = [];
let workerPublishes = 0;

function onWorker(message: unknown): void {
  const msg = message as { worker: Worker };
  published = msg.worker;
  workerKeys.push(Object.keys(message as object).join(","));
  workerPublishes++;
}

let db: DatabaseSync | null = null;
const queryEvents: string[] = [];

function onQuery(message: unknown): void {
  const msg = message as { sql: string; database: DatabaseSync; duration: number };
  queryEvents.push(
    [
      Object.keys(message as object).join(","),
      msg.sql,
      typeof msg.duration,
      String(Number.isInteger(msg.duration)),
      String(msg.duration >= 0),
      String(msg.database === db),
    ].join("|"),
  );
}

async function workerSection(): Promise<void> {
  dc.subscribe("worker_threads", onWorker);
  const worker = new Worker(new URL(import.meta.url), { name: " probe " });
  console.log(
    "worker publish:",
    JSON.stringify(workerKeys),
    "same:",
    published === worker,
    "thread:",
    published !== null && published.threadId === worker.threadId,
  );
  worker.postMessage("go");
  await new Promise<void>((resolve) => {
    worker.on("message", (value: unknown) => console.log("worker said:", value));
    worker.on("exit", () => resolve());
  });
  console.log("worker publishes:", workerPublishes);
  dc.unsubscribe("worker_threads", onWorker);
  const quiet = new Worker(new URL(import.meta.url), { name: "quiet" });
  quiet.postMessage("go");
  await new Promise<void>((resolve) => quiet.on("exit", () => resolve()));
  console.log("after unsubscribe:", workerPublishes);
}

function sqliteSection(): void {
  dc.subscribe("sqlite.db.query", onQuery);
  db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
  console.log("exec:", JSON.stringify(queryEvents));
  queryEvents.length = 0;

  const insert = db.prepare("INSERT INTO t (id, name) VALUES (?, ?)");
  console.log("run:", JSON.stringify(insert.run(1, "one")));
  console.log("run sql:", JSON.stringify(queryEvents));
  queryEvents.length = 0;

  const select = db.prepare("SELECT name FROM t WHERE id = ?");
  console.log("get:", JSON.stringify(select.get(1)), JSON.stringify(queryEvents));
  queryEvents.length = 0;
  console.log("all:", JSON.stringify(select.all(1)), JSON.stringify(queryEvents));
  queryEvents.length = 0;

  db.exec("CREATE TABLE a (x); CREATE TABLE b (y);");
  console.log("multi exec:", JSON.stringify(queryEvents));
  queryEvents.length = 0;
  db.exec("");
  console.log("empty exec:", queryEvents.length);

  const rows: number[] = [];
  for (const row of db.prepare("SELECT id FROM t").iterate()) rows.push((row as { id: number }).id);
  console.log("iterate:", JSON.stringify(rows), JSON.stringify(queryEvents));
  queryEvents.length = 0;

  try {
    db.prepare("SELECT * FROM missing").all();
  } catch (error) {
    console.log("prepare error:", (error as { code: string }).code, queryEvents.length);
  }
  db.close();
  db = null;
  dc.unsubscribe("sqlite.db.query", onQuery);
}

function lateSubscribeSection(): void {
  const opened = new DatabaseSync(":memory:");
  const seen: string[] = [];
  const listener = (message: unknown): void => {
    seen.push((message as { sql: string }).sql);
  };
  dc.subscribe("sqlite.db.query", listener);
  opened.exec("CREATE TABLE late (x)");
  opened.exec("INSERT INTO late VALUES (1)");
  dc.unsubscribe("sqlite.db.query", listener);
  opened.close();
  console.log("late subscribe:", JSON.stringify(seen));
}

function stateOf(error: unknown): string {
  const state = error as { code?: string; message?: string };
  return `${state.code}:${state.message}`;
}

function reentrySection(): void {
  const active = new DatabaseSync(":memory:");
  active.exec("CREATE TABLE r (x)");
  const same = active.prepare("SELECT 1");
  const other = active.prepare("SELECT 2");
  const log: string[] = [];
  let armed = true;
  const listener = (message: unknown): void => {
    log.push((message as { sql: string }).sql);
    if (!armed) return;
    armed = false;
    try {
      same.get();
    } catch (error) {
      log.push("get:" + stateOf(error));
    }
    try {
      same.run();
    } catch (error) {
      log.push("run:" + stateOf(error));
    }
    try {
      same.iterate();
    } catch (error) {
      log.push("iterate:" + stateOf(error));
    }
    try {
      same.close();
      log.push("close:ok");
    } catch (error) {
      log.push("close:" + stateOf(error));
    }
    try {
      log.push("other:" + JSON.stringify(other.get()));
    } catch (error) {
      log.push("other:" + stateOf(error));
    }
    try {
      active.close();
    } catch (error) {
      log.push("db-close:" + stateOf(error));
    }
  };
  dc.subscribe("sqlite.db.query", listener);
  same.get();
  dc.unsubscribe("sqlite.db.query", listener);
  console.log("reentry:", JSON.stringify(log));

  const iterated = active.prepare("SELECT x FROM r UNION ALL SELECT 7");
  const iterator = iterated.iterate();
  const iterLog: string[] = [];
  let armedIter = true;
  const iterListener = (message: unknown): void => {
    iterLog.push((message as { sql: string }).sql);
    if (!armedIter) return;
    armedIter = false;
    try {
      iterator.next();
    } catch (error) {
      iterLog.push("next:" + stateOf(error));
    }
    try {
      iterator.return();
    } catch (error) {
      iterLog.push("return:" + stateOf(error));
    }
    try {
      iterated.all();
    } catch (error) {
      iterLog.push("all:" + stateOf(error));
    }
  };
  dc.subscribe("sqlite.db.query", iterListener);
  const drained: unknown[] = [];
  for (const row of iterator) drained.push(row);
  dc.unsubscribe("sqlite.db.query", iterListener);
  console.log("iterator:", JSON.stringify(iterLog), JSON.stringify(drained));
  active.close();
}

function partialSection(): void {
  const partial = new DatabaseSync(":memory:");
  partial.exec("CREATE TABLE p (x)");
  partial.exec("INSERT INTO p VALUES (1), (2), (3)");
  const stmt = partial.prepare("SELECT x FROM p");
  const log: string[] = [];
  let seen = 0;
  const listener = (message: unknown): void => {
    log.push((message as { sql: string }).sql);
    seen++;
    if (seen !== 2) return;
    try {
      log.push("restart:" + JSON.stringify(stmt.get()));
    } catch (error) {
      log.push("restart:" + stateOf(error));
    }
    try {
      partial.deserialize(new Uint8Array([1, 2, 3]));
    } catch (error) {
      log.push("deserialize:" + stateOf(error));
    }
    try {
      partial[Symbol.dispose]();
      log.push("dispose:ok");
    } catch (error) {
      log.push("dispose:" + stateOf(error));
    }
  };
  dc.subscribe("sqlite.db.query", listener);
  const it = stmt.iterate();
  it.next();
  log.push("outer:" + JSON.stringify(stmt.all()));
  dc.unsubscribe("sqlite.db.query", listener);
  console.log("partial restart:", JSON.stringify(log));

  const iterStmt = partial.prepare("SELECT x FROM p");
  const iterator = iterStmt.iterate();
  const iterLog: string[] = [];
  const iterListener = (message: unknown): void => {
    iterLog.push((message as { sql: string }).sql);
  };
  dc.subscribe("sqlite.db.query", iterListener);
  iterLog.push("first:" + JSON.stringify(iterator.next()));
  iterLog.push("return:" + JSON.stringify(iterator.return()));
  dc.unsubscribe("sqlite.db.query", iterListener);
  console.log("early return:", JSON.stringify(iterLog));
  partial.close();

  const idleDb = new DatabaseSync(":memory:");
  const idleStore = idleDb.createTagStore(4);
  idleStore.get`SELECT 1 AS one`;
  const idleLog: string[] = [];
  const idleListener = (): void => {
    idleStore.clear();
    idleLog.push("size:" + idleStore.size);
  };
  dc.subscribe("sqlite.db.query", idleListener);
  idleDb.exec("SELECT 2");
  dc.unsubscribe("sqlite.db.query", idleListener);
  console.log("idle clear:", JSON.stringify(idleLog), JSON.stringify(idleStore.get`SELECT 1 AS one`));
  idleDb.close();
}

function cryptoSection(): void {
  const indicators: unknown[] = [];
  const listener = (message: unknown): void => {
    indicators.push(message);
  };
  dc.subscribe("crypto.fips.indicator", listener);
  crypto.createHash("sha256").update("x").digest("hex");
  crypto.createHmac("sha256", "k").update("x").digest("hex");
  crypto.randomBytes(4);
  crypto.generateKeyPairSync("ed25519");
  dc.unsubscribe("crypto.fips.indicator", listener);
  console.log("fips indicators:", indicators.length, "getFips:", crypto.getFips());
}

async function main(): Promise<void> {
  await workerSection();
  sqliteSection();
  lateSubscribeSection();
  reentrySection();
  partialSection();
  cryptoSection();
  console.log("done");
}

if (mainThread) {
  main().catch((error: Error) => {
    console.log("failed:", error.message);
    process.exitCode = 1;
  });
} else {
  parentPort!.once("message", () => {
    parentPort!.postMessage("child-done");
    process.exit(0);
  });
}
