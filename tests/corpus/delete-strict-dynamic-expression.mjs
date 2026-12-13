function format(schema, name, lax) {
  return name && (schema.format = name, (name === "time" || lax) && delete schema.format), schema;
}
console.log(JSON.stringify(format({ keep: 1 }, "time", false)));
console.log(JSON.stringify(format({}, "date", false)));

function prune(obj, keep) {
  for (const key in obj) key !== "$ref" && (key in keep || delete obj[key]);
  return obj;
}
console.log(JSON.stringify(prune({ $ref: "ref", drop: 1, keep: 2 }, { keep: true })));

function clear(obj, enabled) {
  return enabled && (delete obj.schema.examples, delete obj.schema.default);
}
const holder = { schema: { examples: [1], default: 2 } };
console.log(clear(holder, false), JSON.stringify(holder));
console.log(clear(holder, true), JSON.stringify(holder));
console.log(clear(holder, true));

const events = [];
function remove(receiver, key) {
  return delete receiver()[key()];
}
function getKey() {
  events.push("key");
  return { toString() { events.push("convert"); return "x"; } };
}
const obj = { x: 1 };
console.log(remove(() => { events.push("receiver"); return obj; }, getKey), events.join(","), Object.hasOwn(obj, "x"));
events.length = 0;
try { remove(() => null, getKey); } catch (error) { console.log(error.name, events.join(",")); }
const fixed = Object.defineProperty({}, "x", { value: 3 });
try { remove(() => fixed, () => "x"); } catch (error) { console.log(error.name, fixed.x); }
const symbol = Symbol("x");
const keyed = { [symbol]: 1, x: 2 };
console.log(remove(() => keyed, () => symbol), keyed[symbol], keyed.x);

function drop(value, key) {
  return delete value[key];
}
const array = JSON.parse("[1]");
for (const key of ["x", "length", "2", "0", "0"]) {
  try { console.log(drop(array, key)); } catch (error) { console.log(error.name, error.message); }
}
console.log(array.length, Object.hasOwn(array, 0));
