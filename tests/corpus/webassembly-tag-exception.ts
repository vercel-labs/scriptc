const attempt = (label: string, f: () => unknown): void => {
  try {
    console.log(label, "=>", String(f()));
  } catch (e) {
    const error = e as Error;
    console.log(label, error.constructor.name, error.message);
  }
};

const tag: WebAssembly.Tag = new WebAssembly.Tag({ parameters: [] });
console.log(tag instanceof WebAssembly.Tag, tag instanceof WebAssembly.Exception);
attempt("empty type", () => tag);
attempt("typed type", () => new WebAssembly.Tag({ parameters: ["i32", "i64"] }));
attempt("unknown parameter", () => new WebAssembly.Tag({ parameters: ["i32", "funcref" as WebAssembly.ValueType] }));
attempt("missing parameters", () => new WebAssembly.Tag({} as unknown as WebAssembly.TagType));
attempt("not a tag type", () => new WebAssembly.Tag(5 as unknown as WebAssembly.TagType));

const typed = new WebAssembly.Tag({ parameters: ["i32", "i64", "f32", "f64", "externref"] });
const payload = { at: "leaf" };
const exception: WebAssembly.Exception = new WebAssembly.Exception(typed, [1, 2n, 1.5, 2.5, payload]);
for (let index = 0; index < 5; index++) console.log("value", index, String(exception.getArg(typed, index)));
console.log("externref identity", exception.getArg(typed, 4) === payload);
console.log("is own", exception.is(typed), "is other", exception.is(new WebAssembly.Tag({ parameters: ["i32"] })));
attempt("past the end", () => exception.getArg(typed, 5));
attempt("negative index", () => exception.getArg(typed, -1));
attempt("bad index", () => exception.getArg(typed, "x" as unknown as number));
attempt("foreign tag", () => exception.getArg(new WebAssembly.Tag({ parameters: ["i32"] }), 0));
attempt("is non-tag", () => exception.is({} as WebAssembly.Tag));

const i32 = new WebAssembly.Tag({ parameters: ["i32"] });
attempt("i32 coercion", () => new WebAssembly.Exception(i32, [1.9]).getArg(i32, 0));
attempt("i64 from a number", () => new WebAssembly.Exception(new WebAssembly.Tag({ parameters: ["i64"] }), [5]));
attempt("v128 value", () => new WebAssembly.Exception(new WebAssembly.Tag({ parameters: ["v128"] }), [0n]));
attempt("short values", () => new WebAssembly.Exception(typed, [1]));
attempt("values not an object", () => new WebAssembly.Exception(typed, 5 as unknown as unknown[]));
attempt("values without length", () => new WebAssembly.Exception(typed, {} as unknown[]));
attempt("typed-array values", () => new WebAssembly.Exception(i32, new Int32Array([9])).getArg(i32, 0));

console.log("stack default", String(new WebAssembly.Exception(tag, []).stack));
console.log("stack off", String(new WebAssembly.Exception(tag, [], { traceStack: false }).stack));
const traced = new WebAssembly.Exception(tag, [], { traceStack: true });
const frames = (traced.stack as string).split("\n");
console.log("stack", typeof traced.stack, frames[0], /^    at /.test(frames[1] ?? ""));

const editable = new WebAssembly.Exception(tag, [], { traceStack: true });
editable.stack = "assigned";
console.log("assigned", editable.stack);
attempt("assign without a trace", () => {
  const plain = new WebAssembly.Exception(tag, []);
  plain.stack = "x";
  return plain.stack;
});

const described = Object.getOwnPropertyDescriptor(traced, "stack") as {
  get: () => unknown;
  set: (value: unknown) => void;
  enumerable: boolean;
  configurable: boolean;
};
console.log(
  "stack descriptor",
  typeof described.get,
  typeof described.set,
  described.enumerable,
  described.configurable,
  "value" in described,
);
console.log("stack getter", described.get.call(traced) === traced.stack, String(described.get.call({})));
const deleted = new WebAssembly.Exception(tag, [], { traceStack: true });
console.log(
  "stack delete",
  Reflect.deleteProperty(deleted, "stack"),
  String(deleted.stack),
  Object.getOwnPropertyNames(deleted).length,
  Object.prototype.hasOwnProperty.call(deleted, "stack"),
  "stack" in deleted,
);
console.log(
  "stack after delete",
  Object.getOwnPropertyDescriptor(deleted, "stack") === undefined,
  Object.keys(deleted).length,
  JSON.stringify(deleted),
);
console.log("stack delete again", Reflect.deleteProperty(deleted, "stack"));
console.log("stack delete untraced", Reflect.deleteProperty(new WebAssembly.Exception(tag, []), "stack"));
const kept = new WebAssembly.Exception(tag, [], { traceStack: true });
const keptAccessor = Object.getOwnPropertyDescriptor(kept, "stack") as {
  get: () => unknown;
  set: (value: unknown) => void;
  enumerable: boolean;
  configurable: boolean;
};
const keptStack = keptAccessor.get.call(kept);
console.log(
  "stack accessor names",
  JSON.stringify((keptAccessor.get as any).name),
  JSON.stringify((keptAccessor.set as any).name),
);
Reflect.deleteProperty(kept, "stack");
console.log(
  "stack saved accessor",
  keptAccessor.get.call(kept) === keptStack,
  String(kept.stack),
  Object.prototype.hasOwnProperty.call(kept, "stack"),
);
keptAccessor.set.call(kept, 123);
console.log(
  "stack saved setter",
  keptAccessor.get.call(kept),
  String(kept.stack),
  Object.prototype.hasOwnProperty.call(kept, "stack"),
);
const neverTraced = new WebAssembly.Exception(tag, []);
keptAccessor.set.call(neverTraced, 123);
console.log(
  "stack saved setter untraced",
  String(keptAccessor.get.call(neverTraced)),
  String(neverTraced.stack),
  Object.prototype.hasOwnProperty.call(neverTraced, "stack"),
);
function assignStrictly(target: WebAssembly.Exception): void {
  "use strict";
  target.stack = "x";
}
attempt("stack assign after delete", () => {
  assignStrictly(deleted);
  return deleted.stack;
});

console.log(
  "options typed array",
  String(new WebAssembly.Exception(tag, [], new Int8Array(2) as unknown as WebAssembly.ExceptionOptions).stack),
);
console.log(
  "options promise",
  String(new WebAssembly.Exception(tag, [], Promise.resolve() as unknown as WebAssembly.ExceptionOptions).stack),
);
class OptionsBag {
  traceStack = true;
}
console.log("options class", typeof new WebAssembly.Exception(tag, [], new OptionsBag() as unknown as WebAssembly.ExceptionOptions).stack);

console.log("json", JSON.stringify(exception), Object.prototype.toString.call(exception));
console.log("inspect", tag, exception);
attempt("tag without new", () => (WebAssembly.Tag as unknown as (t: WebAssembly.TagType) => WebAssembly.Tag)({ parameters: [] }));
attempt("exception without new", () =>
  (WebAssembly.Exception as unknown as (t: WebAssembly.Tag, v: unknown[]) => WebAssembly.Exception)(tag, []),
);
const spreadOrder: string[] = [];
const spreadArgs: unknown[] = [(spreadOrder.push("a"), tag), (spreadOrder.push("b"), [])];
attempt("exception without new spread", () =>
  (WebAssembly.Exception as unknown as (...args: unknown[]) => WebAssembly.Exception)(
    ...spreadArgs,
    (spreadOrder.push("c"), { traceStack: true }),
  ),
);
console.log("spread order", spreadOrder.join(","));
const tagSpreadOrder: string[] = [];
attempt("tag without new spread", () =>
  (WebAssembly.Tag as unknown as (...args: unknown[]) => WebAssembly.Tag)(
    ...[(tagSpreadOrder.push("a"), { parameters: [] }), (tagSpreadOrder.push("b"), 0)],
  ),
);
console.log("tag spread order", tagSpreadOrder.join(","));
try {
  throw exception;
} catch (e) {
  console.log("caught", e === exception, (e as WebAssembly.Exception).is(typed));
}
