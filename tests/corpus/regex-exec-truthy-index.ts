// An exec result read only for nullness, truthiness or `.index` keeps
// Node's behavior: the same null/non-null answer, the same index, and the
// same lastIndex transitions. Results read in any other way keep every
// capture, index, input and groups.
export {};

const lines = ["alpha-1", "beta-22-extra", "bad", "gamma-333", ""];
const shape = /^(\w+)-(\d+)(?:-(\w+))?$/;

// Truthiness only: the captures are never read.
for (const line of lines) {
  const m = shape.exec(line);
  if (m) console.log("yes", JSON.stringify(line));
  else console.log("no", JSON.stringify(line));
}

// Negated truthiness.
for (const line of lines) {
  const m = shape.exec(line);
  if (!m) console.log("missing", JSON.stringify(line));
  else console.log("found", JSON.stringify(line));
}

// Truthiness and `.index`: the index must be the UTF-16 start position.
for (const line of lines) {
  const m = /(\d+)/.exec(line);
  if (m) console.log("at", m.index, line.length);
  else console.log("none");
}

// `let` assigned in a loop: the same result shape, and a global regex's
// lastIndex still advances.
let m: RegExpExecArray | null = null;
const word = /([a-z]+)/g;
while ((m = word.exec("one two three"))) console.log("word", m[0], m.index, word.lastIndex);

// The unparenthesized assignment condition.
let digits: RegExpExecArray | null = null;
const number = /(\d+)/g;
while ((digits = number.exec("a1b22c333"))) console.log("num", digits.index, number.lastIndex);
console.log("after", number.lastIndex);

// A sticky regex driven by a truthy loop keeps its anchored behavior.
let hit: RegExpExecArray | null = null;
const sticky = /(\d+)/y;
while ((hit = sticky.exec("12ab34"))) console.log("sticky", hit.index, sticky.lastIndex);
console.log("sticky end", sticky.lastIndex);

// The declared match-slice type still admits the elided result.
let typed: RegExpExecArray | null = null;
typed = /(x)?(y)/.exec("y");
if (typed) console.log("typed", typed[1], typed[2], typed.index);

// Mixed readers keep their captures, and a result that escapes keeps its
// length, index, input and full contents.
for (const line of lines) {
  const m = shape.exec(line);
  if (m) console.log("caps", m[1], m[2], m[3]);
}

const kept = /(\w)(\d)/.exec("a1");
if (kept !== null) console.log("full", kept.length, kept.index, kept.input, [...kept]);

const stored: RegExpExecArray[] = [];
for (const line of lines) {
  const m = shape.exec(line);
  if (m) stored.push(m);
}
console.log("stored", stored.length, stored[0]?.[2], stored.at(-1)?.index);

// A `.length` read observes the array, so the result stays complete.
const sized = /(a)(b)?/.exec("a");
if (sized) console.log("sized", sized.length, sized[0], sized[1], sized[2]);

// Nonparticipating captures stay present undefined.
const absent = /(q)?(r)/.exec("r");
if (absent) console.log("absent", absent[0], absent[1], absent[2], 1 in absent, 2 in absent);

// Named groups and their index still work through the ordinary result.
const named = /(?<year>\d{4})-(?<month>\d{2})/.exec("on 2026-10");
if (named) console.log("named", named.groups?.year, named.groups?.month, named.index);
