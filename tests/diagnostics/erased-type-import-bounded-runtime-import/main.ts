// The erased type import below is not the only edge to library.js: the
// bounded import() call loads the same file at run time, so the build
// compiles it and the refusal its construct gets stands.
import type { choose } from "./library.js";

export type Chooser = typeof choose;

const target = "./library.js";

function load(name: string) {
  return import(name);
}

await load(target);
console.log("ok");
