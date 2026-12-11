// An array of records whose element type is one arm of a union keeps its
// identity when it is converted to an array of that union: the cast Node
// performs is erased, so the array is the same array, its elements are the
// same objects, and Map/Set/WeakMap keys built from either name meet.
// Differential vs Node.

interface Item {
  value: string;
  label: string;
  disabled?: boolean;
  keywords?: readonly string[];
}

interface Group {
  type: "group";
  label?: string;
  items: readonly Item[];
}

interface Separator {
  type: "separator";
}

type Entry = Item | Group | Separator;

const items: Item[] = [
  { value: "a", label: "A" },
  { value: "b", label: "B", disabled: true },
  { value: "c", label: "C", keywords: ["sea", "sky"] },
];

// The tui collection pattern: a plain item array cast to the union array
// behind a provider.
const provider = (entries: () => readonly Entry[]) => entries;
const list = provider(() => items as readonly Entry[])();

// Array identity: one array under both names.
console.log("array identity", (list as unknown) === (items as unknown));

// Element identity through the union, narrowed back to the item arm.
const first = list[0];
if (first !== undefined && "value" in first) {
  console.log("element identity", first === items[0]);
  console.log("element read", first.value, first.label, first.disabled);
}

// A call that passes the array straight to a union-typed parameter.
function same(entries: readonly Entry[]) {
  return entries;
}
const a = same(items);
const b = same(items);
console.log("parameter identity", (a as unknown) === (b as unknown), a.length);
console.log("parameter length", a.length, b.length);

// Map, Set and WeakMap keys: a key made from the union view finds the item.
const byItem = new Map<Item, number>();
for (const entry of list) {
  if ("value" in entry) byItem.set(entry, byItem.size + 1);
}
console.log("map keys", byItem.get(items[0]), byItem.get(items[1]), byItem.size);

const seen = new Set<Item>();
for (const entry of list) if ("value" in entry) seen.add(entry);
console.log("set keys", seen.has(items[0]), seen.has(items[1]), seen.has(items[2]), seen.size);

const notes = new WeakMap<Item, string>();
for (const entry of list) if ("value" in entry) notes.set(entry, entry.label);
console.log("weak keys", notes.get(items[0]), notes.get(items[2]), notes.get(items[1]));

// Group and separator arms alongside the items in one array.
const mixed: Entry[] = [items[0]!, { type: "separator" }, { type: "group", label: "G", items: items.slice(1) }];
let groups = 0;
let separators = 0;
let plain = 0;
for (const entry of mixed) {
  if ("type" in entry && entry.type === "group") {
    groups += 1;
    for (const child of entry.items) plain += child.value.length;
  } else if ("type" in entry && entry.type === "separator") {
    separators += 1;
  } else {
    plain += entry.value.length;
  }
}
console.log("arms", groups, separators, plain);

// The shared array takes another arm through the union view: the write is
// seen through the plain name, and releasing both names stays sound.
const target: Entry[] = items;
target.push({ type: "group", label: "added", items: [] });
console.log("shared length", items.length, target.length);
const last = target[target.length - 1];
if (last !== undefined && "type" in last && last.type === "group") {
  console.log("pushed arm", last.type, last.label);
}
