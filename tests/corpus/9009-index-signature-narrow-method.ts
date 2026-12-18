type J = string | number | boolean | null | J[] | { [key: string]: J };
function arr(m: { [key: string]: J }): number {
  if (Array.isArray(m.ports)) return m.ports.filter((p): p is number => typeof p === "number").length;
  if (Array.isArray(m["extra"])) return m["extra"].length;
  return 0;
}
function typ(m: { [key: string]: string | number }): string {
  if (typeof m.name === "string") return m.name.toUpperCase();
  return "none";
}
type A = { a: number };
type B = { b: string };
function intype(m: { [key: string]: A | B }): number {
  if ("a" in m.value) return m.value.a.toFixed(1).length;
  return m.value.b.length;
}
type D = { kind: "a"; a: number } | { kind: "b"; b: string };
function disc(m: { [key: string]: D }): string {
  if (m.item.kind === "a") return m.item.a.toFixed(1);
  return m.item.b.toUpperCase();
}
function inst(m: { [key: string]: Date | string }): number {
  if (m.stamp instanceof Date) return m.stamp.getTime();
  return m.stamp.length;
}
console.log(arr({ ports: ["a", 1, "b"], extra: ["x", "y"] }));
console.log(typ({ name: "ok" }));
console.log(intype({ value: { a: 12.5 } }), intype({ value: { b: "hi" } }));
console.log(disc({ item: { kind: "a", a: 3 } }), disc({ item: { kind: "b", b: "yo" } }));
console.log(inst({ stamp: new Date(0) }), inst({ stamp: "abcd" }));
