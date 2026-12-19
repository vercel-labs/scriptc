// String.raw reads a raw segment before it converts the substitution that
// follows it, so a source toString hook that rewrites the template's `raw`
// segments is observed only by the segments Node reads after the conversion.
// Node is the oracle.
const template = { raw: ["a", "b", "c"] };
const hook = {
  name: "hooked",
  toString(): string {
    template.raw[0] = "Z";
    template.raw[1] = "Y";
    return "!";
  },
};
const hooked: { name: string } = hook;
console.log(String.raw(template, hooked));
// Both segments were rewritten, but only the one read after the conversion is
// part of the result.
console.log(template.raw.join(","));

// The second substitution's rewrite of a segment the loop already read is not
// observed either, while the segment after its own conversion is.
const segments = { raw: ["1", "2", "3", "4"] };
const firstHook = {
  id: 1,
  toString(): string {
    segments.raw[2] = "two";
    return "x";
  },
};
const secondHook = {
  id: 2,
  toString(): string {
    segments.raw[2] = "TWO";
    return "y";
  },
};
const first: { id: number } = firstHook;
const second: { id: number } = secondHook;
console.log(String.raw(segments, first, second));
console.log(segments.raw.join(","));

// A template that spells its raw segments inline holds fresh literals no
// conversion can reach, so those are read as written.
console.log(String.raw({ raw: ["<", ">"] }, hooked));
