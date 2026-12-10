// Headers storage, lookup and the typed methods: mixed case, duplicate
// appends, set-cookie, cookie joining, spill past the inline table, live
// mutation from forEach, empty values, copies, Latin-1 values and the
// invalid-name/invalid-value TypeErrors.

function dump(label: string, h: Headers): void {
  const pairs: string[] = [];
  h.forEach((value: string, key: string): void => {
    pairs.push(key + "=" + value);
  });
  console.log(label, JSON.stringify(pairs), JSON.stringify(h.getSetCookie()));
}

const headers = new Headers();
headers.append("content-type", "text/plain");
headers.append("X-Test", "one");
headers.append("x-test", "two");
console.log(
  "get-join",
  JSON.stringify(headers.get("X-TEST")),
  headers.has("x-Test"),
  headers.has("missing"),
);
dump("append", headers);

headers.set("X-Test", "three");
console.log("set-value", JSON.stringify(headers.get("x-test")));
dump("set", headers);

headers.append("cookie", "a=1");
headers.append("cookie", "b=2");
console.log("cookie", JSON.stringify(headers.get("COOKIE")));

headers.append("set-cookie", "x=1");
headers.append("set-cookie", "y=2");
console.log(
  "set-cookie-get",
  JSON.stringify(headers.get("set-cookie")),
  JSON.stringify(headers.getSetCookie()),
);
headers.set("set-cookie", "z=3");
console.log("set-cookie-set", JSON.stringify(headers.getSetCookie()));
dump("set-cookie-after", headers);

headers.delete("Content-Type");
console.log("delete", headers.has("content-type"), JSON.stringify(headers.get("content-type")));
dump("delete-dump", headers);

// Past the inline entry table.
const many = new Headers();
for (let i = 0; i < 20; i++) many.append("x-h" + String(i), "v" + String(i));
console.log("many", many.get("x-h0"), many.get("x-h19"), JSON.stringify(many.getSetCookie()));
dump("many-dump", many);
many.delete("x-h10");
console.log("many-delete", many.has("x-h10"), many.has("x-h11"));

// The forEach callback mutates the table: each step re-reads the live list.
const live = new Headers();
live.set("a", "1");
live.set("b", "2");
live.set("c", "3");
const seen: string[] = [];
live.forEach((value: string, key: string): void => {
  seen.push(key + "=" + value);
  if (key === "a") live.set("b", "B");
  if (key === "b") live.delete("c");
});
console.log("live", JSON.stringify(seen));
dump("live-dump", live);

// Sorted iteration and the thisArg argument.
const ordered = new Headers();
ordered.set("z-last", "1");
ordered.set("a-first", "2");
ordered.set("m-middle", "3");
const context = { tag: "ctx" };
ordered.forEach((value: string, key: string): void => {
  console.log("each", context.tag, key, value);
}, context);

// Empty values, copies, and ByteString storage.
const empty = new Headers();
empty.append("x-empty", "");
empty.append("x-empty", "next");
console.log("empty", JSON.stringify(empty.get("x-empty")));
const copied = new Headers(empty);
console.log("copy", JSON.stringify(copied.get("x-empty")));

const latin = new Headers();
latin.set("x-latin", "café");
console.log("latin", JSON.stringify(latin.get("x-latin")), JSON.stringify([...latin]));

function report(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "ok");
  } catch (error) {
    console.log(label, error instanceof Error ? error.name : "not-error");
  }
}
report("bad-name", () => {
  latin.set("bad name", "v");
});
report("bad-value", () => {
  latin.set("x-test", "a\nb");
});
report("wide-name", () => {
  latin.set("café", "v");
});
report("wide-value", () => {
  latin.set("x-test", "aĀb");
});
report("set-empty-name", () => {
  latin.set("", "v");
});
report("append-empty-name", () => {
  latin.append("", "v");
});
report("get-empty-name", () => {
  latin.get("");
});
report("has-empty-name", () => {
  latin.has("");
});
report("delete-empty-name", () => {
  latin.delete("");
});

// CR and LF at the ends are trimmed like SP and HT; an interior one still
// throws.
const edge = new Headers();
edge.set("x-edge", "\r\n value \n");
console.log("edge", JSON.stringify(edge.get("x-edge")));
edge.append("x-edge-only", "\n\r\t ");
console.log("edge-only", JSON.stringify(edge.get("x-edge-only")));
report("edge-interior", () => {
  edge.set("x-edge-bad", "a\rb");
});
edge.append("x-edge-append", "\r\nd\r\n");
console.log("edge-append", JSON.stringify(edge.get("x-edge-append")));
console.log("edge-entries", JSON.stringify([...edge]));
