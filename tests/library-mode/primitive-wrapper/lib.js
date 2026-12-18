// A library whose JavaScript source converts a checked-dynamic primitive with
// Object() names scr_js_wrapper_to_object from scr_js_wrapper.c. The archive
// must carry the unit or an embedder's link fails on the symbol.
export function boxedType() {
  const value = JSON.parse('"boxed"');
  const boxed = Object(value);
  return typeof boxed;
}
