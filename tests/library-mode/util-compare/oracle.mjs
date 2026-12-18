import { isDeepStrictEqual } from "node:util";

function same() {
  const a = JSON.parse('{"id":1,"nested":{"tag":"x"},"items":[1,2]}');
  const b = JSON.parse('{"id":1,"nested":{"tag":"x"},"items":[1,2]}');
  return isDeepStrictEqual(a, b);
}

function different() {
  const a = JSON.parse('{"id":1,"nested":{"tag":"x"}}');
  const b = JSON.parse('{"id":2,"nested":{"tag":"x"}}');
  return isDeepStrictEqual(a, b);
}

console.log(`same: ${same() ? 1 : 0} different: ${different() ? 1 : 0}`);
