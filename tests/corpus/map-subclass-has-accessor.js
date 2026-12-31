// @ts-nocheck
// A JS subclass's accessor for an inherited Map member shadows the method, in
// a descendant too: a call through the ancestor type runs the getter, never
// the hidden Map storage. The preflight rejects the accessor override itself
// (TS's "defines it as instance member accessor"), so the file is unchecked:
// Node runs the getter either way.
let hasReads = 0;

class HasAccessor extends Map {
  get has() {
    hasReads += 1;
    return (key) => key === "a";
  }
}

const accessor = new HasAccessor();
accessor.set("z", 1);
/** @type {Map<string, number>} */
const asMap = accessor;
console.log(asMap.has("a"), asMap.has("z"), hasReads);

class DeeperAccessor extends HasAccessor {}
const deeper = new DeeperAccessor();
deeper.set("z", 1);
console.log(deeper.has("a"), deeper.has("z"), hasReads);
