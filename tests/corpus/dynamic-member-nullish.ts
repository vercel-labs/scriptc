// `??` over a member read through an untyped receiver: a generic element's
// erased member, a plain any value, and an absent member.
interface El {
  id: string;
  collectCtx?: string;
}

function pick<T extends El>(items: T[]): void {
  for (const el of items) {
    const key = (el as any).collectCtx ?? "?";
    console.log(key);
  }
}
pick([{ id: "a", collectCtx: "x" }, { id: "b" }]);

const dyn: any = { collectCtx: "d" };
console.log(dyn.collectCtx ?? "?");
console.log((dyn as any).missing ?? "fallback");
