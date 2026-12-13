const memory = new WebAssembly.Memory({ initial: 1 });
const table = new WebAssembly.Table({ element: "externref", initial: 2 });
const global = new WebAssembly.Global({ value: "i32", mutable: true }, 7);

const grow = WebAssembly.Memory.prototype.grow;
const get = WebAssembly.Table.prototype.get;
const set = WebAssembly.Table.prototype.set;
const tableGrow = WebAssembly.Table.prototype.grow;
const valueOf = WebAssembly.Global.prototype.valueOf;

console.log(typeof grow, grow.name, grow.length, valueOf.name, valueOf.length);
console.log(get.name, get.length, set.name, set.length, tableGrow.name, tableGrow.length);
console.log(String(grow), String(valueOf));
console.log(
  grow === WebAssembly.Memory.prototype.grow,
  grow === memory.grow,
  get === table.get,
  set === table.set,
  tableGrow === table.grow,
  valueOf === global.valueOf,
  WebAssembly.Memory.prototype["grow"] === grow,
  WebAssembly.Table.prototype["get"] === get,
);
console.log(typeof WebAssembly["Memory.prototype.grow"], WebAssembly["Memory.prototype.grow"]);
console.log(typeof WebAssembly["Memory"]["prototype"]["grow"]);
console.log(
  WebAssembly["compile"] === WebAssembly.compile,
  WebAssembly["instantiate"] === WebAssembly.instantiate,
  WebAssembly["validate"] === WebAssembly.validate,
);
console.log(grow.call(memory, 1), memory.buffer.byteLength);
console.log(tableGrow.call(table, 2), table.length);
set.call(table, 0, "held");
console.log(get.call(table, 0), get.call(table, 1));
console.log(valueOf.call(global), valueOf.call(global) + 1);

for (const receiver of [undefined, null, {}, memory]) {
  try {
    valueOf.call(receiver);
  } catch (error) {
    console.log(error.name + ": " + error.message);
  }
}
try {
  grow.call(global, 1);
} catch (error) {
  console.log(error.name + ": " + error.message);
}
try {
  grow.call(memory, -1);
} catch (error) {
  console.log(error.name + ": " + error.message);
}
try {
  get.call(table, 9);
} catch (error) {
  console.log(error.name + ": " + error.message);
}

const note = (value) => {
  console.log("argument", value);
  return value;
};
try {
  WebAssembly.Memory.prototype.grow(note(-1));
} catch (error) {
  console.log("direct", error.name + ": " + error.message);
}

function growZeroPages() {
  const before = memory.buffer;
  console.log("grow(0)", grow.call(memory, 0), before.byteLength, before.detached);
  console.log("grown", memory.buffer !== before, memory.buffer.byteLength);
}
growZeroPages();
