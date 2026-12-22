// Method calls chained onto a receiver an expression produces: a ??=, ||= or
// plain assignment, a conditional and a comma expression. Each receiver
// evaluates once and the call dispatches on the collection it holds.
class Holder {
  map: Map<string, number> | undefined;
  other: Map<string, number> | undefined;
  setv: Set<string> | undefined;
  list: number[] | undefined;
  text: string | undefined;
}

const holder = new Holder();

function put(k: string, v: number): void {
  (holder.map ??= new Map()).set(k, v);
}
put("a", 1);
put("b", 2);
console.log("map", holder.map?.size, holder.map?.get("a"), holder.map?.get("b"));

const got = (holder.map ??= new Map()).get("a");
console.log("get", got);

(holder.other ||= new Map()).set("c", 3);
console.log("or", holder.other?.get("c"));

(holder.map = new Map()).set("d", 4);
console.log("plain", holder.map?.get("d"), holder.map?.size);

const current = holder.map;
const chosen = false ? current : new Map<string, number>();
chosen.set("e", 5);
console.log("conditional", chosen.get("e"));

(holder.setv ??= new Set()).add("x").add("y");
console.log("set", holder.setv?.size, holder.setv?.has("y"));

(holder.list ??= []).push(1, 2);
console.log("array", holder.list?.join(","), (holder.list ??= []).length);

const shouted = (holder.text ??= "hi").toUpperCase();
const picked = (holder.text ||= "z");
console.log("string", shouted, picked, holder.text);

let calls = 0;
class Once {
  map: Map<string, number> | undefined;
  touch(): Map<string, number> {
    calls += 1;
    return (this.map ??= new Map());
  }
}
const once = new Once();
const gotMap = once.touch().set("k", 1) === once.map;
console.log("once", gotMap, calls);
