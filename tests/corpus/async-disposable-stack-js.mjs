const attempt = async (label, f) => {
  try {
    console.log(label, await f());
  } catch (e) {
    console.log(label, e.name + ": " + e.message);
  }
};

const stack = new AsyncDisposableStack();
const order = [];
const resource = (name) => ({
  async [Symbol.asyncDispose]() {
    order.push("dispose " + name);
  },
});
console.log(stack.use(resource("a")) !== null, stack.adopt(7, (v) => order.push("adopt " + v)));
stack.defer(() => order.push("defer"));
stack.use(resource("b"));
const moved = stack.move();
moved.defer(() => order.push("after move"));
console.log(stack.disposed, moved.disposed, moved instanceof AsyncDisposableStack);
await moved[Symbol.asyncDispose]();
console.log(order.join(", "));
console.log(moved.disposeAsync() instanceof Promise, moved.disposed);
await attempt("use after dispose", () => moved.use(null));

await attempt("use number", () => new AsyncDisposableStack().use(5));
await attempt("defer non-function", () => new AsyncDisposableStack().defer("x"));
await attempt("use null", () => new AsyncDisposableStack().use(null));

const { defer, disposeAsync, use } = moved;
await attempt("detached defer", () => defer(() => {}));
await attempt("detached disposeAsync", () => disposeAsync());
const holder = { asyncMethod: moved.disposeAsync, syncMethod: moved.defer, useMethod: moved.use };
await attempt("disposeAsync on a plain object", () => holder.asyncMethod());
await attempt("defer on a plain object", () => holder.syncMethod(() => {}));
await attempt("use on a plain object", () => holder.useMethod(null));
console.log(defer.length, disposeAsync.length, disposeAsync.name, moved[Symbol.asyncDispose] === moved.disposeAsync);

const late = [];
const ticks = new AsyncDisposableStack();
ticks.defer(() => late.push("first"));
ticks.defer(async () => {
  await null;
  late.push("second");
});
const done = ticks.disposeAsync();
late.push("sync");
await done;
console.log(late.join(","), ticks.disposed);

await attempt("extra use argument", () => new AsyncDisposableStack().use(null, 1));

await using topLevel = resource("top");
console.log("module body");
