// `new URLSearchParams(value)` over a typed record: Node.js finds no
// iterator on a plain object and enumerates its own enumerable string keys,
// appending each value as a string. Insertion order is kept.
const body: Record<string, string> = { first: "1", second: "2" };
console.log(new URLSearchParams(body).toString());
const built: Record<string, string> = {};
built["z"] = "9";
built["a"] = "7";
console.log(new URLSearchParams(built).toString());
console.log(new URLSearchParams({ inline: "1" }).toString());
const empty: Record<string, string> = {};
const params = new URLSearchParams(empty);
params.append("kept", "yes");
console.log(params.toString());
