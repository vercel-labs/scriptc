// A computed-key store into an index-signature container can replace any
// entry, so a narrowing of a named member must not survive it: the read
// after the store answers the value the container holds now.
type Bag = { [key: string]: string | number };

const bag: Bag = { x: 1 };
const name = "x";
if (typeof bag.x === "number") {
  bag[name] = "changed";
  console.log("computed", typeof bag.x);
}

const bracketed: Bag = { y: 2 };
const other = "y";
if (typeof bracketed["y"] === "number") {
  bracketed[other] = "changed";
  console.log("bracketed", typeof bracketed["y"]);
}

// The write may go through an alias: the guard's member is untouched in the
// source, but the same container's entry changed.
const guarded: Bag = { z: 1 };
const alias = guarded;
if (typeof guarded.z === "number") {
  const key = "z";
  alias[key] = "changed";
  console.log("alias", typeof guarded.z);
}
