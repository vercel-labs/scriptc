// A recursive union reached first below a long chain of records, where its
// mapping meets the type-mapping depth limit, and then mapped near the top of
// another declaration: the shallow mapping compiles it (the failure at the
// depth limit says nothing about a mapping with more depth left), and the
// values behave as under Node.

type Chain0 = { kind: "c0"; next: Chain1 };
type Chain1 = { kind: "c1"; next: Chain2 };
type Chain2 = { kind: "c2"; next: Chain3 };
type Chain3 = { kind: "c3"; next: Chain4 };
type Chain4 = { kind: "c4"; next: Chain5 };
type Chain5 = { kind: "c5"; next: Chain6 };
type Chain6 = { kind: "c6"; next: Chain7 };
type Chain7 = { kind: "c7"; next: Chain8 };
type Chain8 = { kind: "c8"; next: Chain9 };
type Chain9 = { kind: "c9"; next: Chain10 };
type Chain10 = { kind: "c10"; next: Chain11 };
type Chain11 = { kind: "c11"; next: Chain12 };
type Chain12 = { kind: "c12"; next: Chain13 };
type Chain13 = { kind: "c13"; next: Chain14 };
type Chain14 = { kind: "c14"; next: Chain15 };
type Chain15 = { kind: "c15"; next: Chain16 };
type Chain16 = { kind: "c16"; next: Chain17 };
type Chain17 = { kind: "c17"; next: Chain18 };
type Chain18 = { kind: "c18"; next: Chain19 };
type Chain19 = { kind: "c19"; next: Chain20 };
type Chain20 = { kind: "c20"; next: Chain21 };
type Chain21 = { kind: "c21"; next: Chain22 };
type Chain22 = { kind: "c22"; next: Chain23 };
type Chain23 = { kind: "c23"; next: Chain24 };
type Chain24 = { kind: "c24"; next: Chain25 };
type Chain25 = { kind: "c25"; next: Chain26 };
type Chain26 = { kind: "c26"; next: Chain27 };
type Chain27 = { kind: "c27"; next: Chain28 };
type Chain28 = { kind: "c28"; next: Chain29 };
type Chain29 = { kind: "c29"; next: Chain30 };
type Chain30 = { kind: "c30"; next: Chain31 };
type Chain31 = { kind: "c31"; next: Chain32 };
type Chain32 = { kind: "c32"; next: Chain33 };
type Chain33 = { kind: "c33"; next: Chain34 };
type Chain34 = { kind: "c34"; next: Chain35 };
type Chain35 = { kind: "c35"; next: Chain36 };
type Chain36 = { kind: "c36"; next: Chain37 };
type Chain37 = { kind: "c37"; next: Chain38 };
type Chain38 = { kind: "c38"; next: Chain39 };
type Chain39 = { kind: "c39"; value: number };
type Branch = { kind: "branch"; kids: Tree[]; tail: Chain0 };
type Leaf = { kind: "leaf"; value: number };
type Tree = Branch | Leaf;
type Deep0 = { level: number; inner?: Deep1 };
type Deep1 = { level: number; inner?: Deep2 };
type Deep2 = { level: number; inner?: Deep3 };
type Deep3 = { level: number; inner?: Deep4 };
type Deep4 = { level: number; inner?: Deep5 };
type Deep5 = { level: number; inner?: Deep6 };
type Deep6 = { level: number; inner?: Deep7 };
type Deep7 = { level: number; inner?: Deep8 };
type Deep8 = { level: number; inner?: Deep9 };
type Deep9 = { level: number; inner?: Deep10 };
type Deep10 = { level: number; inner?: Deep11 };
type Deep11 = { level: number; inner?: Deep12 };
type Deep12 = { level: number; inner?: Deep13 };
type Deep13 = { level: number; inner?: Deep14 };
type Deep14 = { level: number; inner: Tree[] };

function depth(d: Deep0 | undefined): number {
  let n = 0;
  let cur: unknown = d;
  while (cur !== undefined && typeof cur === "object" && cur !== null && "level" in cur) {
    n++;
    cur = (cur as { inner?: unknown }).inner;
  }
  return n;
}
const deep: Deep0 = { level: 0 };
console.log(depth(deep), JSON.stringify(deep));

function count(t: Tree): number {
  return t.kind === "branch" ? 1 + t.kids.reduce((s, k) => s + count(k), 0) + t.tail.kind.length : 1;
}
const tail: Chain0 = { kind: "c0", next: { kind: "c1", next: { kind: "c2", next: { kind: "c3", next: { kind: "c4", next: { kind: "c5", next: { kind: "c6", next: { kind: "c7", next: { kind: "c8", next: { kind: "c9", next: { kind: "c10", next: { kind: "c11", next: { kind: "c12", next: { kind: "c13", next: { kind: "c14", next: { kind: "c15", next: { kind: "c16", next: { kind: "c17", next: { kind: "c18", next: { kind: "c19", next: { kind: "c20", next: { kind: "c21", next: { kind: "c22", next: { kind: "c23", next: { kind: "c24", next: { kind: "c25", next: { kind: "c26", next: { kind: "c27", next: { kind: "c28", next: { kind: "c29", next: { kind: "c30", next: { kind: "c31", next: { kind: "c32", next: { kind: "c33", next: { kind: "c34", next: { kind: "c35", next: { kind: "c36", next: { kind: "c37", next: { kind: "c38", next: { kind: "c39", value: 7 } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } } };
const leaf: Tree = { kind: "leaf", value: 7 };
const tree: Tree = { kind: "branch", kids: [leaf, { kind: "branch", kids: [leaf], tail }], tail };
console.log(count(tree), JSON.stringify(tree).length, tree.kind);
