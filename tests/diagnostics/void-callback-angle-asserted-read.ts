/**
 * An angle-bracket assertion on a void-typed member names the same function,
 * and the read erases the denial result. Type-strip mode rejects the
 * syntax, so there is no Node oracle; the program pins the refusal, like the
 * `as` form of the same call.
 */
type Cb = (req: { path: string }) => void;
const o: { check: Cb } = { check: (req) => req.path === "/admin" };
console.log(Boolean((<Cb>o.check)({ path: "/admin" })));
