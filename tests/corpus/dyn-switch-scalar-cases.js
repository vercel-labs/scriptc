// A switch over an untyped value whose case tests are strings, numbers or
// booleans compares each test with the value's payload in place, with the
// same answers as strict equality: no coercion between kinds, NaN matches
// nothing, -0 matches 0, wrapper objects match no primitive, and case tests
// run lazily in source order with fall-through.

function attributeName(name) {
  switch (name) {
    case "className":
      return "class";
    case "tabIndex":
      return "tabindex";
    case "dir":
    case "role":
    case "width":
      return name;
    case "htmlFor":
      return "for";
    default:
      return "?" + String(name);
  }
}

const names = ["className", "tabIndex", "dir", "role", "width", "htmlFor", "id", "", "classname"];
for (const name of names) console.log(JSON.stringify(name), attributeName(name));
console.log(attributeName(new String("className")));
console.log(attributeName(1));
console.log(attributeName(null));
console.log(attributeName(undefined));
console.log(attributeName(true));

function escapeChar(code) {
  switch (code) {
    case 34:
      return "&quot;";
    case 38:
      return "&amp;";
    case 39:
      return "&#x27;";
    case 60:
      return "&lt;";
    case 62:
      return "&gt;";
    case 0:
      return "zero";
    case NaN:
      return "nan";
    default:
      return "plain";
  }
}

const text = "a<b & \"c\" 'd'>";
let escaped = "";
for (let i = 0; i < text.length; i++) {
  const answer = escapeChar(text.charCodeAt(i));
  escaped += answer === "plain" ? text[i] : answer;
}
console.log(escaped);
console.log(escapeChar(-0), escapeChar(0), escapeChar(NaN), escapeChar("60"), escapeChar(60.5));
console.log(escapeChar(new Number(60)), escapeChar(false));

function flag(value) {
  switch (value) {
    case true:
      return "yes";
    case false:
      return "no";
    case "true":
      return "string";
    case 1:
      return "one";
  }
  return "none";
}

console.log(flag(true), flag(false), flag("true"), flag(1), flag(0), flag("false"), flag(new Boolean(true)));

// Non-literal tests: a const string, a computed string and a number
// expression, evaluated only until a case matches.
const prefix = "data-";
const order = [];
function test(label, value) {
  order.push(label);
  return value;
}
function kind(value) {
  switch (value) {
    case test("a", prefix + "id"):
      return "data id";
    case test("b", prefix):
      return "prefix";
    case test("c", 2 * 21):
      return "answer";
    case test("d", "x".repeat(3)):
      return "xxx";
    default:
      return "other";
  }
}

for (const value of ["data-id", "data-", 42, "xxx", "42", {}]) {
  order.length = 0;
  console.log(kind(value), order.join(""));
}

// Fall-through and a default in the middle.
function fall(value) {
  const out = [];
  switch (value) {
    case "a":
      out.push("a");
    default:
      out.push("default");
    case 2:
      out.push("2");
      break;
    case false:
      out.push("false");
  }
  return out.join(",");
}

for (const value of ["a", 2, false, "b", 0]) console.log(String(value), fall(value));

// Values read from parsed JSON and object properties.
const records = JSON.parse('[{"t":"div"},{"t":"span"},{"t":3},{"t":true},{"t":null},{"t":"img"}]');
let tags = "";
for (const record of records) {
  switch (record.t) {
    case "div":
      tags += "D";
      break;
    case "span":
      tags += "S";
      break;
    case 3:
      tags += "3";
      break;
    case true:
      tags += "T";
      break;
    default:
      tags += "_";
  }
}
console.log(tags);
