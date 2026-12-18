// filehandle.readableWebStream(options) validates its argument the way Node
// does: null, a function and an array are rejected as the "options"
// argument, an autoClose that is neither a boolean nor undefined is rejected
// as the "options.autoClose" property, and an omitted or undefined autoClose
// is accepted. A proxy is classified by its target but named through its own
// traps, a rejected function's name is read through its accessor and
// converted with ToString, a rejected argument leaves the handle locked, and
// a closed handle answers its state error before the argument is looked at.
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = fs.mkdtempSync(join(tmpdir(), "scr-fh-web-stream-options-"));
const file = join(dir, "data.bin");
fs.writeFileSync(file, Buffer.from("hello world\n"));

// A proxy answers typeof and Array.isArray for its target, and the name and
// the options the message reports are read through the proxy's own get trap.
// Only a callable proxy is rejected here: a proxy over an array or a class
// instance cannot be built by this compiler.
const functionProxy = new Proxy(function () {}, {
  get(target, key, receiver) {
    if (key === "name") return "masked";
    return Reflect.get(target, key, receiver);
  },
});
const anonymousFunctionProxy = new Proxy(function () {}, {
  get(target, key, receiver) {
    if (key === "name") return "";
    return Reflect.get(target, key, receiver);
  },
});
const throwingNameProxy = new Proxy(function () {}, {
  get(target, key, receiver) {
    if (key === "name") throw new Error("name trap");
    return Reflect.get(target, key, receiver);
  },
});
const symbolNameProxy = new Proxy(function () {}, {
  get(target, key, receiver) {
    if (key === "name") return Symbol("masked");
    return Reflect.get(target, key, receiver);
  },
});
const throwingCoercionProxy = new Proxy(function () {}, {
  get(target, key, receiver) {
    if (key === "name") {
      return {
        toString() {
          throw new Error("toString hook");
        },
      };
    }
    return Reflect.get(target, key, receiver);
  },
});
const coercedNameProxy = new Proxy(function () {}, {
  get(target, key, receiver) {
    if (key === "name") {
      return {
        toString() {
          return "coerced";
        },
      };
    }
    return Reflect.get(target, key, receiver);
  },
});

// An ordinary function's name is read through its own accessor, so a
// throwing getter surfaces in place of the argument error.
const throwingNameFunction = function () {};
Object.defineProperty(throwingNameFunction, "name", {
  configurable: true,
  get() {
    throw new Error("name getter");
  },
});
const renamedFunction = function () {};
Object.defineProperty(renamedFunction, "name", {
  configurable: true,
  get() {
    return "renamed";
  },
});
const rejectedOptionsProxy = new Proxy({}, {
  get(target, key, receiver) {
    if (key === "autoClose") return "true";
    return Reflect.get(target, key, receiver);
  },
});
const acceptedOptionsProxy = new Proxy({}, {
  get(target, key, receiver) {
    if (key === "autoClose") return true;
    return Reflect.get(target, key, receiver);
  },
});

const labels = [
  "omitted",
  "undefined",
  "null",
  "function",
  "array",
  "autoClose null",
  "autoClose number",
  "autoClose string",
  "autoClose object",
  "autoClose undefined",
  "autoClose false",
  "proxy function",
  "proxy anonymous function",
  "proxy throwing name",
  "proxy symbol name",
  "proxy throwing name coercion",
  "proxy coerced name",
  "function throwing name getter",
  "function name getter",
  "proxy options rejected",
  "proxy options accepted",
];
const options: any[] = [
  undefined,
  undefined,
  null,
  () => {},
  [],
  { autoClose: null },
  { autoClose: 1 },
  { autoClose: "true" },
  { autoClose: {} },
  { autoClose: undefined },
  { autoClose: false },
  functionProxy,
  anonymousFunctionProxy,
  throwingNameProxy,
  symbolNameProxy,
  throwingCoercionProxy,
  coercedNameProxy,
  throwingNameFunction,
  renamedFunction,
  rejectedOptionsProxy,
  acceptedOptionsProxy,
];

for (let i = 0; i < labels.length; i++) {
  const handle = await fs.promises.open(file, "r");
  try {
    const stream = i === 0 ? handle.readableWebStream() : handle.readableWebStream(options[i]);
    await stream.cancel();
    console.log(labels[i], "ok");
  } catch (err) {
    const error = err as { name: string; code?: string; message: string };
    console.log(labels[i], error.name, error.code, error.message);
  } finally {
    await handle.close().catch(() => {});
  }
}

// A rejected options argument leaves the handle locked, as Node locks it
// before it reads the options: a following valid call answers the state
// error instead of starting a stream.
const retries: [string, any][] = [
  ["null then retry", null],
  ["autoClose null then retry", { autoClose: null }],
  ["proxy function then retry", functionProxy],
];
for (const [label, rejected] of retries) {
  const handle = await fs.promises.open(file, "r");
  try {
    handle.readableWebStream(rejected);
    console.log(label, "first call ok");
  } catch (err) {
    const error = err as { name: string; code?: string; message: string };
    console.log(label, error.name, error.code, error.message);
  }
  try {
    const stream = handle.readableWebStream();
    await stream.cancel();
    console.log(label, "retry ok");
  } catch (err) {
    const error = err as { name: string; code?: string; message: string };
    console.log(label, "retry", error.name, error.code, error.message);
  }
  await handle.close().catch(() => {});
}

// The handle's state error comes first: a closed handle with a null options
// argument answers the state error, not the argument error.
const closed = await fs.promises.open(file, "r");
await closed.close();
try {
  closed.readableWebStream(null as any);
  console.log("closed with null options", "no error");
} catch (err) {
  const error = err as { name: string; code?: string; message: string };
  console.log("closed with null options", error.name, error.code, error.message);
}

fs.rmSync(dir, { recursive: true, force: true });
