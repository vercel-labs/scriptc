// A computed member read on the bare Symbol global: the well-known symbols, a missing key
// (undefined) and the value kinds Node reports.
var k = "iterator";
console.log("iterator", Symbol[k] === Symbol.iterator);
var d = "dispose";
console.log("dispose", Symbol[d] === Symbol.dispose);
var missing = "nope";
console.log("missing", Symbol[missing] === undefined);
console.log("typeof", typeof Symbol["asyncDispose"], typeof Symbol["toStringTag"]);
// The function members a computed read reaches keep their real functions.
var f = "for";
var forFn = Symbol[f];
console.log("for", typeof forFn, forFn("z") === Symbol.for("z"));
var kf = "keyFor";
console.log("keyFor", typeof Symbol[kf], Symbol[kf](Symbol.for("w")));
