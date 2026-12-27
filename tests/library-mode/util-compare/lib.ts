// A library whose program compares checked-dynamic values with
// util.isDeepStrictEqual names scr_util_is_deep_strict_equal from
// scr_util_compare.c. The archive must carry the unit (with the parseArgs
// unit scr_util.c) or an embedder's link fails on the symbol.
import { isDeepStrictEqual } from "node:util";

export function same(): boolean {
  const a: any = JSON.parse('{"id":1,"nested":{"tag":"x"},"items":[1,2]}');
  const b: any = JSON.parse('{"id":1,"nested":{"tag":"x"},"items":[1,2]}');
  return isDeepStrictEqual(a, b);
}

export function different(): boolean {
  const a: any = JSON.parse('{"id":1,"nested":{"tag":"x"}}');
  const b: any = JSON.parse('{"id":2,"nested":{"tag":"x"}}');
  return isDeepStrictEqual(a, b);
}
