const pairs = (): any[] => [["a", 1], ["b", 2]];
const values = (): any[] => ["a", "b"];
const proto = Object.getPrototypeOf([1, 2][Symbol.iterator]()) as any;
const original = proto.next;
let calls = 0;
proto.next = function (this: unknown) {
  calls++;
  return original.call(this);
};

console.log("fromEntries", JSON.stringify(Object.fromEntries(pairs())), "calls", calls);
console.log("map", JSON.stringify(Array.from(new Map(pairs()))), "calls", calls);
console.log("set", JSON.stringify(Array.from(new Set(values()))), "calls", calls);
const key = { k: 1 };
console.log("weakmap", String(new WeakMap([[key, 1]]) instanceof WeakMap), "calls", calls);
console.log("weakset", String(new WeakSet([key]) instanceof WeakSet), "calls", calls);
const growing: any[] = [];
growing.push({
  get 0() {
    growing.push(["late", 9]);
    return "a";
  },
  get 1() {
    return 1;
  },
});
console.log("appended", JSON.stringify(Object.fromEntries(growing)), "calls", calls);
const growingMap = new Map(growing.slice(0, 1));
console.log("appendedMap", JSON.stringify(Array.from(growingMap)), "calls", calls);
proto.next = original;
console.log("restored", JSON.stringify(Object.fromEntries(pairs())), "calls", calls);
