// A generic collector takes a thunk returning entries typed by a union of
// the item, a group and a separator. With two inferred item shapes the
// entry union grows a record arm per shape beside the tagged arms; the
// `in` guard over it must still narrow and read `type` instead of asking
// the union for a discriminant every record arm owns.
interface CollectionItem {
  value: string;
  label: string;
  disabled?: boolean;
}
interface CollectionGroup<Item extends CollectionItem> {
  type: "group";
  items: readonly Item[];
}
interface CollectionSeparator {
  type: "separator";
}
type CollectionEntry<Item extends CollectionItem> = Item | CollectionGroup<Item> | CollectionSeparator;

function createCollection<Item extends CollectionItem>(config: {
  entries: () => readonly CollectionEntry<Item>[];
}): string[] {
  const out: string[] = [];
  for (const entry of config.entries()) {
    if ("type" in entry) out.push(`tagged:${entry.type}`);
    else out.push(`item:${entry.value}:${String(entry.disabled === true)}`);
  }
  return out;
}

const rows = createCollection({
  entries: () => [
    { value: "inbox", label: "Inbox" },
    { value: "sent", label: "Sent", disabled: true },
    { type: "group", items: [{ value: "a", label: "A" }] },
    { type: "separator" },
  ],
});
console.log(rows.join("|"));
