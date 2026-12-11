// A generic-interface spread call on a native handle: the prepared method is
// NULL for handles (full dispatch), so the spread call must reach the
// handle's own method instead of applying a NULL callee.
interface Setter {
  set<T>(key: string, value: T): unknown;
  get(key: string): unknown;
}
const map = new Map<string, number>() as any as Setter;
const entry: [string, number] = ["k", 1];
try {
  map.set(...entry);
  console.log(map.get("k"));
} catch (e: any) {
  console.log(e.name, e.message);
}
