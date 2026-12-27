// String.raw evaluates every argument left to right before it reads
// template.raw, so a substitution that retags the template is observed, and
// bigint substitutions stringify through ToString.
const template = { raw: ["a", "b"] };
const retag = (next: string[]): number => {
  template.raw = next;
  return 1;
};
console.log(String.raw(template, retag(["X", "Y"])));

const inline = { raw: ["p", "q"] };
console.log(String.raw(inline, (inline.raw = ["R", "S"], 2)));

const tag = { raw: ["left", "right"] };
const swapTag = (): string => {
  tag.raw = ["LEFT", "RIGHT"];
  return "mid";
};
console.log(String.raw(tag, swapTag(), tag.raw.join("/")));

const big = 9007199254740993n;
console.log(String.raw`n=${big}`);
console.log(String.raw({ raw: ["n=", ""] }, big));
console.log(String.raw`zero=${0n} neg=${-42n}`);
let counter = 0n;
const nextBig = (): bigint => {
  counter += 1n;
  return counter;
};
console.log(String.raw`${nextBig()}-${nextBig()}`, counter);
console.log(String.raw({ raw: ["<", ">"] }, { a: 1 }));
console.log(String.raw({ raw: ["u", "v"] }, undefined, null, true));

// A sequenced `undefined` substitution runs its side effect before the raw
// read and spells "undefined" the way ToString does.
const sequenced = { raw: ["s", "t"] };
console.log(String.raw(sequenced, (sequenced.raw = ["S", "T"], undefined)));

// Reassigning the template variable inside a substitution is not observed:
// the first argument already evaluated to the original object.
let rebound = { raw: ["r", "b"] };
console.log(String.raw(rebound, (rebound = { raw: ["X", "Y"] }, 1)));
