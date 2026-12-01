// A void-typed call's result is read as a value: Node answers what the
// callee returns, and the compiled call must carry it.

type Cb = (req: { path: string }) => void;
const fns: Cb[] = [(req) => req.path === "/admin"];
console.log(Boolean(fns[0]!({ path: "/admin" })));
const handlers = new Map<string, Cb>();
handlers.set("blocked", (req) => req.path === "/admin");
console.log(Boolean(handlers.get("blocked")!({ path: "/admin" })));
