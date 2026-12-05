// A member write through `as any` on a record whose layout does not declare
// it adds the own property to the object, as Node does, and a later read
// through the same erased receiver sees it.
interface C {
  id: string;
}

const c: C = { id: "x" };
const scanStats = { collectAt: "a" };
(c as any).collectCtx = scanStats.collectAt;
console.log((c as any).collectCtx, Object.keys(c).join(","), JSON.stringify(c));

function maybe(flag: boolean): C | undefined {
  return flag ? c : undefined;
}
(maybe(true) as any).collectCtx = "y";
console.log((c as any).collectCtx, c.id);

// An assertion over a missing value throws Node's member-write TypeError.
try {
  (maybe(false) as any).collectCtx = "z";
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
