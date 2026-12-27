// A dynamic value asserted as a module reads its members off the value, as
// Node does. The assertion is erased: reading a member never checks the
// value as a module view first, so a plain object answers its own members
// and an absent one answers undefined.

const parsed = JSON.parse('{"filename":"a.js"}') as ScriptcModule;
console.log(parsed.filename, parsed.id);

const missing = JSON.parse("{}") as ScriptcModule;
console.log(missing.filename, typeof missing.require);

// The receiver is evaluated once per member read: a call that parses, and a
// getter, each run a single time for one read, as Node runs them.
let lookups = 0;
function parseView(): unknown {
  lookups += 1;
  return { filename: "b.js" };
}

const fromCall = parseView() as ScriptcModule;
console.log(fromCall.filename, lookups);

const holder = {
  get view(): unknown {
    lookups += 1;
    return { id: "stored" };
  },
};
const fromGetter = holder.view as ScriptcModule;
console.log(fromGetter.id, lookups);
