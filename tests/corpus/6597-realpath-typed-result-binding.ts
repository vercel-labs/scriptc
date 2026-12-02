// A TYPED read of fs.realpathSync keeps #4689's ambient signature: the
// one-argument call answers a string, so the result carries String's own
// methods, and the .native member types the same. The checked-callable
// storage a JavaScript binding of this member takes does not apply to a
// TypeScript source (the typed result stays precise).
import * as fs from "node:fs";

const resolved: string = fs.realpathSync("/");
console.log(typeof resolved, resolved.toUpperCase().length > 0, resolved === "/");

const viaNative: string = fs.realpathSync.native("/");
console.log(typeof viaNative, viaNative.toUpperCase().length > 0, viaNative === "/");
