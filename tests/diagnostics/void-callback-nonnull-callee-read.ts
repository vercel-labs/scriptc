/**
 * A non-null assertion on the callee names the same void-typed function, and
 * the read erases to undefined. Node reads the function's answer, true for
 * both requests.
 */
type Cb = (req: { path: string }) => void;
const fns: Cb[] = [(req) => req.path === "/admin"];
console.log(Boolean(fns[0]!({ path: "/admin" })));
const handlers = new Map<string, Cb>();
handlers.set("blocked", (req) => req.path === "/admin");
console.log(Boolean(handlers.get("blocked")!({ path: "/admin" })));
