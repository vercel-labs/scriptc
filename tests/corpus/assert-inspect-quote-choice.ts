// util.inspect's quote selection inside assert messages, byte-for-byte
// against Node's strEscape: single quotes by default; double quotes when the
// text has ' but no "; backticks only when it has both and neither ` nor ${;
// single quotes with each ' escaped once it has all of them. The C0/DEL
// escapes keep their spelling inside whichever quote is chosen.
import assert from "node:assert";

function messageOf(f: () => void): string {
  try {
    f();
    return "DID NOT THROW";
  } catch (e) {
    return e instanceof Error ? e.message : "not an Error";
  }
}

function unequal(value: string): string {
  return messageOf(() => assert.notStrictEqual(value, value));
}

// No quote character in the text: single quotes.
console.log(JSON.stringify(unequal("plain")));
// Two short ones: the not-equal inline form keeps the chosen quotes too.
console.log(JSON.stringify(unequal("'")));
console.log(JSON.stringify(unequal("'\"")));
// A ' alone: double quotes, with the ' left raw and a backslash escaped.
console.log(JSON.stringify(unequal("it's\\a")));
// The C0 escapes stay inside the double quotes.
console.log(JSON.stringify(unequal("it's a\nb\tc\u0000d\u007f")));
// A " alone, a ` alone, and ${ alone: each still inspects with single quotes.
console.log(JSON.stringify(unequal('say "hi"')));
console.log(JSON.stringify(unequal("tick ` here")));
console.log(JSON.stringify(unequal("dollar ${ here")));
// ' with ": backticks, both quote characters raw.
console.log(JSON.stringify(unequal("it's a \"test\"")));
console.log(JSON.stringify(unequal("it's \"a\"\u0007b")));
// ' with " and a backtick: single quotes again, each ' escaped.
console.log(JSON.stringify(unequal("it's \"a\" `test`")));
// ' with " and ${: single quotes too, and ${ is never escaped.
console.log(JSON.stringify(unequal("it's \"a\" ${test}")));
// Everything at once.
console.log(JSON.stringify(unequal("it's \"a\" `b` ${c} \\")));
// The strict-equal diff and the deep-equal header pick the same way.
console.log(JSON.stringify(messageOf(() => assert.strictEqual("it's \"a\" `b`", "x"))));
console.log(JSON.stringify(messageOf(() => assert.strictEqual("it's", "x"))));
console.log(JSON.stringify(messageOf(() => assert.deepStrictEqual("it's", "x"))));
console.log("done");
