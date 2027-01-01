// Intersection types and their runtime shape. Object-member intersections
// intern through the record path, primitive brands erase to their primitive
// whatever their markers hold, and callable hybrids map to '%call' records.
// A primitive intersected with a construct signature still fences.

// The producers have a BODY (an ambient `declare function` would compile to
// Node's ReferenceError at the call instead — the declare-erasure stance).
// A data field is a marker on a primitive: this one compiles and reports
// nothing.
type RuntimeDecorated = number & { value: number };
function decorate(): RuntimeDecorated {
  return 1 as RuntimeDecorated;
}
console.log(decorate());
// A construct signature describes a callable value, so it keeps SC2008.
type RuntimeConstructor = number & { new (): object };
function measure(): RuntimeConstructor {
  return 1 as RuntimeConstructor;
}
console.log(measure());
// Markers have no runtime slot after primitive-brand erasure. A use
// that tries to observe one retains a clean unsupported-site diagnostic.
type VisibleBrand = string & { readonly __brand: "VisibleBrand" };
const visible = "value" as VisibleBrand;
console.log(visible.__brand);
type VisibleMetadata = number & { metadata?: string };
const described: VisibleMetadata = 1;
console.log(described.metadata);
// The primitive representation never manufactures these fields.
