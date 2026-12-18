console.log(String.prototype.trim.call(" \u00a0 x \n"), String.prototype.trim.call(false), String.prototype.trim.call(-0));
console.log(String.prototype.trimStart.call(12), String.prototype.trimEnd.call(true));
console.log(String.prototype.trimLeft.call("  x"), String.prototype.trimRight.call("x  "));
console.log(String.prototype.charAt.call(12345, 2), String.prototype.charCodeAt.call("AB", 1));
console.log(String.prototype.indexOf.call(12345, "3"), String.prototype.includes.call(12345, 34));
console.log(String.prototype.startsWith.call("abc", "b", 1), String.prototype.endsWith.call("abc", "b", 2));
console.log(String.prototype.slice.call(true, 1), String.prototype.substring.call("abcdef", "2", "4"));
console.log(String.prototype.repeat.call(12, "2"), String.prototype.padStart.call(42, 4, "0"), String.prototype.padEnd.call(42, 4, "0"));
console.log(String.prototype.split.call("a,b", ",").join("|"), String.prototype.toLowerCase.call("ABC"), String.prototype.toUpperCase.call("abc"));
console.log(String.prototype.trim.call({}), String.prototype.trim.call([1, 2]), String.prototype.trim.call(new Error("test")));

const scalar = Math.floor(1.9) === 1 ? 42 : "  abc  ";
console.log(String.prototype.trim.call(scalar));

let trace = "";
function receiver() { trace += "r"; return "  ab  "; }
function search() { trace += "s"; return "a"; }
function position() { trace += "p"; return "2"; }
console.log(String.prototype.indexOf.call(receiver(), search(), position()), trace);

let nullishTrace = "";
function nullReceiver() { nullishTrace += "r"; return null; }
function searched() { nullishTrace += "s"; return "x"; }
try {
  String.prototype.indexOf.call(nullReceiver(), searched());
} catch (error) {
  console.log(nullishTrace, error.name);
  console.log(error.message);
}
try {
  String.prototype.trim.call(undefined);
} catch (error) {
  console.log(error.name);
}
try {
  String.prototype.split.call();
} catch (error) {
  console.log(error.name);
}

let extraTrace = "";
function extra() { extraTrace += "e"; throw new Error("argument"); }
try {
  String.prototype.trim.call(null, extra());
} catch (error) {
  console.log(extraTrace, error.message);
}

// A boxed receiver must remain a runtime decision. Every argument runs
// once before nullish validation or a user-defined conversion hook.
let dynamicTrace = "";
function boxed(value) { dynamicTrace += "r"; return value; }
function needle() { dynamicTrace += "s"; return "b"; }
function offset() { dynamicTrace += "p"; return 0; }
const convertible = { toString() { dynamicTrace += "c"; return "abc"; } };
console.log(String.prototype.indexOf.call(boxed(convertible), needle(), offset()), dynamicTrace);
dynamicTrace = "";
console.log(String.prototype.indexOf.call(boxed("undefined"), void needle()), dynamicTrace);
dynamicTrace = "";
try {
  String.prototype.indexOf.call(boxed(undefined), needle(), offset());
} catch (error) {
  console.log(dynamicTrace, error.name, error.message);
}
dynamicTrace = "";
try {
  String.prototype.indexOf.call(boxed(null), extra());
} catch (error) {
  console.log(dynamicTrace, extraTrace, error.message);
}

// Saving the method routes the call through the runtime's prototype dispatcher.
const code = String.prototype.charCodeAt;
console.log(code.call("abc", 0), code.call("abc"), code.call("abc", "1.9"));
console.log(code.call("abc", -1), code.call("", 0), code.call("abc", Infinity));
console.log(code.call("🐈", 0), code.call("🐈", 1), code.call(123, 2));
const text = { toString() { console.log("receiver"); return "abc"; } };
const index = { valueOf() { console.log("index"); return 2; } };
console.log(code.call(text, index));
try {
  code.call("abc", Symbol());
} catch (error) {
  console.log(error.name);
}
