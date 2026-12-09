// A string parameter's storage may be a widened union while the checker
// still types it `string` (runtime-optional storage). Indexing it at run
// time must agree with Node for in-bounds, out-of-bounds, fractional and
// NaN keys, and for a loop that appends one code unit at a time.
function probe(s: string): void {
  for (let i = -1; i <= 3; i += 0.5) console.log(i, JSON.stringify(s[i]));
  console.log(JSON.stringify(s[1.5]), JSON.stringify(s[NaN]), JSON.stringify(s[0]));
  let pieces = "";
  for (let i = 0; i < s.length; i++) pieces += s[i];
  console.log(pieces, pieces.length);
}

probe("héllo");
probe("");
