// A computed member read on the bare Array global: the statics the compiler lowers and a
// missing key (undefined).
var k = "isArray";
console.log("isArray", Array[k]([]), Array[k]({}));
var missing = "nope";
console.log("missing", Array[missing] === undefined);
// Array.from through a computed read is the real function.
var f = "from";
console.log("from", typeof Array[f], Array[f]("ab").join("-"));
