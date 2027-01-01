// A generic arrow declared inside a function is a function value like any
// other one (#5606): each call of the enclosing function makes a new function
// object, every read in one call answers that same object, and a call through
// the value monomorphizes from the call site's types.

function make() {
  const id = <T>(x: T) => x;
  return { id };
}

const a = make();
console.log(a.id(42), a.id("hi"), a.id === make().id);

// The value is the one object the declaration made, however often the frame
// reads it and whatever shape the read sits in.
function makeTwice() {
  const id = <T>(x: T) => x;
  const alias = id;
  return { id, alias, both: [id, alias] };
}
const two = makeTwice();
console.log(two.id === two.alias, two.both[0] === two.id, two.id === makeTwice().id);

// An alias read as a value is the target's object, and calls through it
// specialize like calls through the target.
function makeAlias() {
  const id = <T>(x: T) => x;
  const alias = id;
  return { id, alias };
}
const aliased = makeAlias();
console.log(aliased.id === aliased.alias, aliased.alias("a"), aliased.alias(3) + 1);

// A closure over the frame reads the alias before its declaration. The alias
// has no storage of its own; once the declaration runs it holds the target's
// one function object, as in JavaScript.
function lateAlias() {
  const id = <T>(x: T) => x;
  const read = () => alias;
  const alias = id;
  return { read, id };
}
const late = lateAlias();
console.log(typeof late.read(), late.read() === late.id, late.read()(8));

// A read pinned to a concrete signature and a generic read are the same
// object, and both call.
function makePinned() {
  const id = <T>(x: T) => x;
  const f: (x: number) => number = id;
  return { id, f };
}
const pinned = makePinned();
console.log(pinned.f(7), pinned.f === pinned.id, pinned.id("s"));

// An instantiation expression names a value of a function-scoped binding.
function makeInstantiated() {
  const same = <T>(x: T): T => x;
  return same<number>;
}
console.log(makeInstantiated()(3), makeInstantiated() === makeInstantiated());

// A type-only reference and aliases that are only called keep the binding
// call-only: the declaration stores no value and every call specializes,
// including through a variadic binding, whose read as a value stays refused.
function restCalls(first: number): number {
  const rest = <T>(...xs: T[]): number => xs.length;
  type Rest = typeof rest;
  const alias = rest;
  const keep: Rest = rest;
  return rest(first) + alias(1, 2) + keep(1, 2, 3);
}
console.log(restCalls(7));

// The frame's values travel with the value: a parameter the arrow reads and a
// binding it writes.
function makeLabelled(prefix: string) {
  const label = <T>(x: T): string => `${prefix}:${String(x)}`;
  return { label };
}
console.log(makeLabelled("p").label(1), makeLabelled("p").label === makeLabelled("p").label);

function makeCounter(start: number) {
  let n = start;
  const next = <T>(x: T): string => {
    n = n + 1;
    return `${String(x)}:${n}`;
  };
  return { next };
}
const counter = makeCounter(10);
const other = makeCounter(100);
console.log(counter.next("a"), counter.next("b"), other.next("c"), counter.next === other.next);

// The name and arity Node reports: a named function expression keeps its own
// name, and `length` counts the declaration's parameters before the first
// default or rest.
function metadata() {
  const original = function inner<T>(x: T): T {
    return x;
  };
  const pick = <T>(first: T = 1 as T, second: T = 2 as T): T => second;
  const join = <T>(first: T, second: T): string => `${String(first)}${String(second)}`;
  const id = <T>(x: T): T => x;
  return { original, pick, join, id };
}
console.log(
  metadata().original.name,
  metadata().original(5),
  metadata().pick.length,
  metadata().join.length,
  metadata().id.length,
);

// A named function expression whose body WRITES a captured binding travels
// through the frame's boxes (the environment form), and its `.name` is still
// its own, never the binding it initializes.
function metadataWritten() {
  let n = 0;
  const counted = function tally<T>(x: T): T {
    n = n + 1;
    return x;
  };
  return { counted, calls: () => n };
}
const written = metadataWritten();
console.log(written.counted.name, written.counted(1), written.calls());

// Records and arrays keep their identity through the erased call.
function makeIdentity() {
  const id = <T>(x: T): T => x;
  return { id };
}
const record = { k: 1 };
const list = [1, 2];
console.log(makeIdentity().id(record) === record, makeIdentity().id(list) === list);

// A closure over the frame reads the same object the frame reads.
function makeClosure() {
  const id = <T>(x: T) => x;
  const get = () => id;
  return { get, self: get() };
}
const closed = makeClosure();
console.log(closed.get() === closed.self, closed.get()("g"), makeClosure().get() === makeClosure().get());
