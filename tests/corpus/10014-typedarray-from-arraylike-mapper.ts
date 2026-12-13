// `TypedArray.from(source, mapper)` accepts any array-like source, not only
// strings, arrays and typed arrays: the runtime's Array.from iterator reads
// `length`, coerces it, and answers absent indexed elements as undefined,
// exactly as JavaScript specifies. Encoding tables build their byte maps
// this way — `Uint8Array.from({ length: 256 }, (_, code) => ...)`.
const fromLengthOnly = Uint8Array.from({ length: 4 } as any, (_: any, index: any) => index * 2 + 1);
console.log("length-only", Array.from(fromLengthOnly).join(","));

// Present elements are read through the object and passed to the mapper.
const withValues = Uint8Array.from({ length: 3, 0: 10, 1: 20, 2: 30 } as any, (v: any) => v + 1);
console.log("valued", Array.from(withValues).join(","));

// Absent elements inside the length reach the mapper as undefined, paired
// with their index.
const seen: string[] = [];
Uint8Array.from({ length: 2 } as any, (v: any, i: any) => {
  seen.push(`${i}:${typeof v}`);
  return 0;
});
console.log("sparse", seen.join(","));

// Iterable sources keep working through the same lowering.
const fromArray = Uint8Array.from([1, 2, 3], (x: any) => x * 10);
console.log("array", Array.from(fromArray).join(","));
const fromString = Uint8Array.from("ab" as any, (c: any) => (c as string).charCodeAt(0));
console.log("string", Array.from(fromString).join(","));

// The indexed reads are LIVE: the mapper runs interleaved with the reads,
// so a mapper that writes the source changes what the later indices read,
// and indexed getters fire per read in order.
const mutable: any = { length: 3, 0: 1, 1: 2, 2: 3 };
const live = Uint8Array.from(mutable, (v: any, i: any) => {
  if (i === 0) mutable[2] = 30;
  return v;
});
console.log("live", Array.from(live).join(","));
// Iterable sources snapshot before the mapper runs: the write to arr[2]
// changes nothing. Array-like reads stay live, so the write to like[2]
// is what index 2 reads (990 wraps to 222 in the conversion).
const arr: any = [1, 2, 3];
const fromArr = Uint8Array.from(arr, (v: any, i: any) => { if (i === 0) arr[2] = 99; return v * 10; });
console.log("array-snapshot", Array.from(fromArr).join(","));
const like2: any = { length: 3, 0: 1, 1: 2, 2: 3 };
const fromLike = Uint8Array.from(like2, (v: any, i: any) => { if (i === 0) like2[2] = 99; return v * 10; });
console.log("like-live", Array.from(fromLike).join(","));
