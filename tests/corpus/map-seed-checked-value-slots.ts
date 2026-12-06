// `new Map(entries)` where the destination slot is typed `unknown`: the
// seed's own key and value box into the checked-dynamic slot, exactly as
// `set(key, value)` boxes them, instead of refusing the seed.
interface Question {
  type: string;
  instructions: string;
}

const base: Record<string, Question> = {
  a: { type: "boolean", instructions: "yes or no" },
  b: { type: "choice", instructions: "pick one" },
};
const questions = new Map<string, unknown>(Object.entries(base));
console.log(questions.size, questions.has("a"), questions.has("z"));
console.log(JSON.stringify(questions.get("a")));
console.log(JSON.stringify(questions.get("b")));

// Primitive values box too, over an explicitly typed tuple-array value.
const counts: Record<string, number> = { one: 1, two: 2 };
const byNumber = new Map<string, unknown>(Object.entries(counts));
console.log(byNumber.size, byNumber.get("two"), typeof byNumber.get("two"));
console.log([...byNumber.keys()].join(","));

// Duplicate keys keep the first insertion position and the last value.
const pairs: [string, number][] = [
  ["x", 7],
  ["y", 8],
  ["x", 9],
];
const last = new Map<string, unknown>(pairs);
console.log(last.size, [...last.keys()].join(","), last.get("x"), last.get("y"));

// An array value is the seeded array, writable through the map.
const rows: [string, number[]][] = [["evens", [2, 4]]];
const byRef = new Map<string, unknown>(rows);
const evens = byRef.get("evens") as number[];
console.log(evens.length, evens.join("|"));
evens.push(6);
console.log(rows[0]![1]!.join(","));

// `unknown` keys box with their own value.
const keyed = new Map<unknown, string>([
  [1, "one"],
  [2, "two"],
]);
console.log(keyed.size, keyed.get(1), keyed.get(2), keyed.has(3));

// An empty tuple-array value seeds an empty map.
const none: [string, number][] = [];
console.log(new Map<string, unknown>(none).size);
