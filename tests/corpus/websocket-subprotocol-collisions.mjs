// The WebSocket constructor's subprotocol check must not be steerable into
// quadratic work: a long list of distinct valid tokens that all collide in
// the runtime's old duplicate-detection hash is rejected with Node's
// SyntaxError in O(N log N) time. The list is offered with a duplicate at
// the end, so the check has to run to the end of the list; every element's
// ToString runs before the list is judged, as in Node's sequence conversion.
const valid = new Set();
const codes = [];
for (let c = 0x21; c <= 0x7e; c++) {
  const ch = String.fromCharCode(c);
  if (!"()<>@,;:\\\"/[]?={}".includes(ch)) {
    valid.add(ch);
    codes.push(c);
  }
}
// The old validator's FNV-1a hash over ASCII, kept to its low 16 bits (the
// table slot). A two-character suffix can put any prefix on the target slot:
// the last byte fixes the low eight bits and the byte before it the high
// eight, so one table lookup finds a valid suffix for each prefix.
const P16 = 1099511628211 % 65536;
const O16 = Number(1469598103934665603n % 65536n);
const TARGET = 0x1234;
let inverse = 1;
for (let i = 0; i < 5; i++) inverse = (inverse * (2 - P16 * inverse)) % 65536;
const want = (TARGET * inverse) % 65536;
// The suffix lookup is solved on demand: a slot a prefix actually lands on
// is searched once, and the answer is cached (zero is "not looked up"; a
// stored value is the suffix plus two, so a slot with no solution is cached
// too).
const suffix = new Int32Array(65536);
function suffixFor(h) {
  const cached = suffix[h];
  if (cached !== 0) return cached - 2;
  let found = -1;
  for (const c1 of codes) {
    const h1 = (((h ^ c1) * P16) >>> 0) % 65536;
    if ((h1 & 0xff00) === (want & 0xff00)) {
      const c2 = (h1 ^ want) & 0xff;
      if (valid.has(String.fromCharCode(c2))) {
        found = c1 * 256 + c2;
        break;
      }
    }
  }
  suffix[h] = found + 2;
  return found;
}
function hash16(text) {
  let h = O16;
  for (let i = 0; i < text.length; i++) h = ((h ^ text.charCodeAt(i)) * P16) % 65536;
  return h;
}
// Distinct valid tokens, all on one hash slot: "s<decimal(i)>S" cannot be
// confused with another token's prefix, and the filling char is uppercase so
// it never appears in the decimal digits.
function colliding(count) {
  const tokens = [];
  for (let i = 0; i < count; i++) {
    const base = "s" + String(i) + "S";
    let filler = "";
    for (;;) {
      const found = suffixFor(hash16(base + filler));
      if (found >= 0) {
        tokens.push(
          base + filler + String.fromCharCode(Math.floor(found / 256)) +
            String.fromCharCode(found % 256),
        );
        break;
      }
      filler += "A";
    }
  }
  return tokens;
}
function rejected(count) {
  const list = colliding(count);
  list.push(list[0]);
  const start = Date.now();
  let outcome = "no throw";
  try {
    new WebSocket("ws://127.0.0.1:1/", list);
  } catch (error) {
    outcome = error.name;
  }
  return [outcome, Date.now() - start];
}
const small = rejected(30000);
const large = rejected(60000);
console.log("rejected", small[0], large[0]);
console.log("bounded", large[1] <= small[1] * 2 + 100);

const coerced = [];
const element = (tag, value) => ({
  toString() {
    coerced.push(tag);
    return value;
  },
});
try {
  new WebSocket("ws://127.0.0.1:1/", [element("0", "ok"), element("1", "a b"), element("2", "c")]);
} catch {
  // the bad token is the list's error
}
console.log("coerced", coerced.join(","));

function explode() {
  const keep = "a";
  if (keep.length !== 0) throw new TypeError("boom");
  return keep;
}
const throwing = [{ toString: () => "a" }, { toString: explode }];
try {
  new WebSocket("ws://127.0.0.1:1/", throwing);
} catch (error) {
  console.log("throwing", error.name, error.message);
}
