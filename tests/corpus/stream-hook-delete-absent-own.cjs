// Deleting a stream hook the instance does not own returns without throwing,
// like Node, even for a compiler-emitted subclass with no dynamic property
// table: the class-view deletion must not run on an absent table.
const { Writable } = require("node:stream");
class Bare extends Writable {}
const bare = new Bare();
delete bare._write;
console.log("ok");
