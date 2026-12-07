// Bracket-keyed reads of a regex match's named-groups projection. The
// checker spells `m.groups` as an index-signature record or undefined, and
// ink's colorize indexes it by a literal name (`matches.groups['value']`);
// the projection lowers to one record, so the read dispatches from that
// record instead of refusing the union receiver.
const re = /(?<value>\d+)\s*(?<unit>\w+)?/;
const match = re.exec("42 kb");

console.log(match.groups["value"], match.groups["unit"]);
console.log(JSON.stringify(match.groups["missing"]));

const key = "value";
console.log(match.groups[key]);

const picked = ["value", "unit"].map((name) => match.groups[name]).join(",");
console.log(picked);

// A nonparticipating named group holds an own undefined.
const partial = /(?<head>x)(?<tail>y)?/.exec("x");
console.log(partial.groups["head"], partial.groups["tail"]);

// The nullable receiver's projection throws Node's exact TypeError.
try {
  /(?<alpha>x)/.exec("y").groups["alpha"];
} catch (error) {
  console.log(error.constructor.name + ": " + error.message);
}
