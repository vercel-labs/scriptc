// The tui plain-items createCollection path (vercel-labs/tui, the
// ctate/collection-items change reported as a consumer packet), instantiated
// by a generic component: items keep their identity across refreshes,
// disabled flags and in-place pushes with a generation counter work, and
// every collection function stays static (no SC6107, no SC6001) under
// --strict. collection.ts is that change's file, copied verbatim.
// Differential vs Node.

import { createCollection, type CollectionEntry, type CollectionItem } from "./collection.ts";

interface Tab extends CollectionItem {
  pinned: boolean;
}

function List<T extends CollectionItem>(props: { items: readonly T[] }) {
  const collection = createCollection({ items: () => props.items });
  return collection;
}

const tabs: Tab[] = [
  { value: "a", label: "A", pinned: false },
  { value: "b", label: "B", pinned: true, disabled: true },
  { value: "c", label: "C", pinned: false, keywords: ["sea"] },
];

const list = List({ items: tabs });
console.log("identity", list.itemAt(0) === tabs[0], list.itemAt(1) === tabs[1], list.count());
console.log("values", list.values().join(","), list.labelAt(1), list.firstEnabled());
console.log("disabled", list.isDisabled("b"), list.isDisabledAt(2), list.isDisabled("a"));
console.log("index", list.indexOf("c"), list.rowIndexOf("b"), list.rowIndexOf("missing"));

const generation = { n: 1 };
const live = createCollection({ items: () => tabs, generation: () => generation.n });
console.log("initial", live.values().join(","), live.count());
tabs.push({ value: "d", label: "D", pinned: false });
generation.n += 1;
console.log("pushed", live.values().join(","), live.count(), live.itemAt(3) === tabs[3]);

// A group/separator collection through the entries path keeps working with
// the same row and index code.
const mixed: CollectionEntry<Tab>[] = [
  { type: "separator" },
  { type: "group", label: "G", items: tabs.slice(0, 2) },
  tabs[2]!,
];
const entries = createCollection({ entries: () => mixed });
console.log("entries", entries.rows().length, entries.count(), entries.firstEnabled());
