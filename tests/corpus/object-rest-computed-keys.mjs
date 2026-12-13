function omit(messages, key) {
  const { [key]: said, ...others } = messages ?? {};
  console.log(said, JSON.stringify(others));
}
omit({ a: 1, b: 2 }, "a");
omit({ 2: "two", b: 2 }, 2);
omit("abc", 1);
omit(null, "missing");

const first = Symbol("same");
const second = Symbol("same");
function split(obj, key) {
  const { [key]: picked, ...rest } = obj;
  console.log(picked, rest[first], rest[second], rest.same, Object.getOwnPropertySymbols(rest).length);
}
split({ [first]: 1, [second]: 2, same: 3 }, first);
split({ [first]: 1, [second]: 2, same: 3 }, {
  [Symbol.toPrimitive](hint) { console.log(hint); return first; },
});

const events = [];
function source() {
  events.push("source");
  return {
    get a() { events.push("a"); return undefined; },
    get b() { events.push("b"); return 2; },
    get c() { events.push("c"); return 3; },
    get d() { events.push("d"); return 4; },
  };
}
function pick(makeSource, makeKey) {
  const { [makeKey()]: a = events.push("default"), b, [makeKey()]: c, ...rest } = makeSource();
  console.log(a, b, c, JSON.stringify(rest));
}
let index = 0;
function nextKey() {
  events.push("key");
  return { toString() { events.push("convert"); return index++ === 0 ? "a" : "c"; } };
}
pick(source, nextKey);
console.log(events.join(","));
events.length = 0;
try { pick(() => null, nextKey); } catch (error) { console.log(error.name, events.length); }
