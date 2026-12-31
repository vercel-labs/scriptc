// String.raw reads `template.raw` once (Get(template, "raw")) and keeps that
// array and its length for the whole loop, so a substitution's toString hook
// that replaces the member with another array, or appends segments to the array
// it captured, changes neither the segments read after it nor the loop's bound.
// Node is the oracle.
const template = { raw: ["a", "b", "c"] };
const replacement = ["X", "Y", "Z", "W"];
const swap = {
  name: "swap",
  toString(): string {
    template.raw = replacement;
    return "!";
  },
};
const swapped: { name: string } = swap;
console.log(String.raw(template, swapped));
console.log(template.raw.join(","));

// The array the call captured is the one whose segments the loop keeps reading,
// even though the member now names a different array.
console.log(replacement.join(","));

// Segments appended past the captured length are never part of the result,
// while the loop still reads the ones it captured.
const grown = ["p", "q", "r"];
const appended = { raw: grown };
const grow = {
  name: "grow",
  toString(): string {
    grown.push("S", "T");
    return "?";
  },
};
const appendedHook: { name: string } = grow;
console.log(String.raw(appended, appendedHook));
console.log(grown.join(","));

// A second substitution's append past the captured length is dropped the same
// way, and the segments after the last conversion come from the captured array.
const shared = ["1", "2", "3", "4"];
const sharedTemplate = { raw: shared };
const first = {
  name: "first",
  toString(): string {
    shared.push("5");
    return "x";
  },
};
const second = {
  name: "second",
  toString(): string {
    shared.push("6");
    return "y";
  },
};
const firstHook: { name: string } = first;
const secondHook: { name: string } = second;
console.log(String.raw(sharedTemplate, firstHook, secondHook));
console.log(shared.join(","));
