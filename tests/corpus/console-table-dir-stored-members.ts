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
const columnReads: string[] = [];
const sparseRow = new Proxy({ a: 1 }, {
  get(target: any, key: any) {
    columnReads.push("get:" + String(key));
    return target[key];
  },
});
table([sparseRow], ["a", "missing"]);
console.log("sparse row", JSON.stringify(columnReads));
const inheritedRow: any = new Proxy(Object.create({ b: 2 }), {
  get(target: any, key: any) {
    columnReads.push("inherited:" + String(key));
    return target[key];
  },
});
table([inheritedRow], ["a", "b"]);
console.log("inherited row", JSON.stringify(columnReads));
for (const proxied of [new Proxy({ length: 1, 0: "name" }, {}), new Proxy(function () {}, {})]) {
  try {
    table(rows, proxied as any);
  } catch (error) {
    const refusal = error as NodeJS.ErrnoException;
    console.log("proxied properties", refusal.code, (error as Error).message);
  }
}
const rowReads: string[] = [];
const topLevelRow = new Proxy({ row: { a: 1 } }, {
  getOwnPropertyDescriptor(target: any, key: any) {
    rowReads.push("desc:" + String(key));
    return Object.getOwnPropertyDescriptor(target, key);
  },
  get(target: any, key: any) {
    rowReads.push("get:" + String(key));
    return target[key];
  },
});
table(topLevelRow);
console.log("top-level row", JSON.stringify(rowReads));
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
assertValue(false, { x: 1 });
assertValue(false, Symbol("s"));
assertValue(false, { toString() { throw new Error("boom"); } } as any);
assertValue(false, "%s %d", "x", 2);
assertValue(false, 5);
assertValue(false, ["a", "b"]);
clear();
