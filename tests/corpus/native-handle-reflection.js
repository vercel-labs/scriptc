"use strict";
function attempt(label, run) {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error) {
    console.log(label, error.constructor.name + ": " + error.message);
  }
}
function handled(value, key) {
  return Reflect.deleteProperty(value, key);
}

const date = new Date(0);
attempt("date prototype", () => {
  const prototype = Object.getPrototypeOf(date);
  return [
    typeof prototype,
    prototype === Reflect.getPrototypeOf(date),
    Object.getOwnPropertyNames(prototype)[0],
    typeof prototype.getTime,
    Object.getOwnPropertyNames(prototype).length,
  ];
});

const fresh = new Date(0);
attempt("date absent", () => handled(fresh, "absent"));
attempt("date member", () => handled(fresh, "getTime"));
attempt("date own", () => {
  fresh.tag = 1;
  const removed = handled(fresh, "tag");
  return [removed, "tag" in fresh, Object.keys(fresh).length];
});
attempt("date locked", () => {
  Object.defineProperty(fresh, "locked", { value: 1, configurable: false });
  return [handled(fresh, "locked"), "locked" in fresh];
});
attempt("date strict locked", () => {
  delete fresh.locked;
  return "reached";
});
attempt("date strict absent", () => {
  delete fresh.never;
  return "reached";
});

const regexp = /a/g;
attempt("regexp absent", () => handled(regexp, "absent"));
attempt("regexp member", () => handled(regexp, "exec"));
attempt("regexp lastIndex", () => handled(regexp, "lastIndex"));
attempt("regexp strict lastIndex", () => {
  delete regexp.lastIndex;
  return "reached";
});
attempt("regexp own", () => {
  regexp.tag = 1;
  return [handled(regexp, "tag"), Object.keys(regexp).join(","), regexp.test("aa")];
});

const map = new Map([[1, 2]]);
attempt("map absent", () => handled(map, "absent"));
attempt("map member", () => handled(map, "get"));
attempt("map own", () => {
  map.tag = 1;
  const removed = handled(map, "tag");
  return [removed, map.size, Object.keys(map).length];
});
attempt("map strict locked", () => {
  Object.defineProperty(map, "locked", { value: 1, configurable: false });
  delete map.locked;
  return "reached";
});

const set = new Set([1]);
attempt("set absent", () => handled(set, "absent"));
attempt("set own", () => {
  set.tag = 1;
  return [handled(set, "tag"), set.size];
});
attempt("set strict locked", () => {
  Object.defineProperty(set, "locked", { value: 1, configurable: false });
  delete set.locked;
  return "reached";
});

const buffer = new ArrayBuffer(2);
attempt("arraybuffer absent", () => handled(buffer, "absent"));
attempt("arraybuffer own", () => {
  buffer.tag = 1;
  return [handled(buffer, "tag"), Object.keys(buffer).length, buffer.byteLength];
});

const frozen = new Date(0);
frozen.tag = 1;
Object.freeze(frozen);
attempt("frozen date strict delete", () => {
  delete frozen.tag;
  return "reached";
});
attempt("frozen date reflect delete", () => {
  return [handled(frozen, "tag"), Object.keys(frozen).length, frozen.tag];
});
