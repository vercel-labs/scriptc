const rows = [
  { name: "alpha", size: 3 },
  { name: "beta", size: 4 },
];
const anyProperties: any = ["size", "name"];
console.table(rows, anyProperties);
console.table(rows, ["name"]);
console.table([new Error("boom")]);
console.table({ a: new RangeError("range") });
const accessorRow = {
  plain: 1,
  get computed() {
    return 42;
  },
  method() {
    return 1;
  },
};
console.table([accessorRow]);
console.table(new Error("top"));
try {
  console.table(rows, JSON.parse('"bad"'));
} catch (error) {
  const e = error as Error & { code?: string };
  console.log("bad properties", e.name, e.code ?? "", e.message);
}

const log = console.log;
const info = console.info;
const debug = console.debug;
const warn = console.warn;
const error = console.error;
const table = console.table;
const dir = console.dir;
const dirxml = console.dirxml;
const count = console.count;
const group = console.group;
const groupEnd = console.groupEnd;
const assertValue = console.assert;
const clear = console.clear;

log("stored log", 1, { a: 2 });
info("stored info");
debug("stored debug");
warn("stored warn");
error("stored error");
table(rows, ["name"]);
table([{ name: "gamma", size: 5 }]);
const throwingGet: any = {
  get() {
    throw new Error("proxy");
  },
};
const trapRow = new Proxy({ a: 1 }, throwingGet);
try {
  table([trapRow]);
} catch (error) {
  console.log("trap", (error as Error).message);
}
const plainRow = new Proxy({ a: 1, b: 2 }, {});
table([plainRow]);
try {
  table(null, "bad" as any);
} catch (error) {
  const refusal = error as NodeJS.ErrnoException;
  console.log("properties", refusal.code, (error as Error).message);
}
const throwingKeys: any = {
  ownKeys() {
    throw new Error("keys");
  },
};
const trapKeys = new Proxy({ a: 1 }, throwingKeys);
try {
  table([trapKeys]);
} catch (error) {
  console.log("keys", (error as Error).message);
}
dir(Buffer.from("hi"));
dir(Buffer.from([1, 2, 3]), { depth: 0 });
dir({ buf: Buffer.from("x"), deep: { nested: Buffer.from([255]) } });
dir({ b: Buffer.from([65, 255]), child: { n: 1 } }, { depth: 0 });
dirxml("stored dirxml");
count("stored count");
count("stored count");
group("stored group");
log("in group");
groupEnd();
assertValue(true, "fine");
assertValue(false, "boom", 1);
assertValue(false);
clear();
