// dom.ts is initialized here before list.ts loads it, so list.ts's only
// remaining work is the load; that initializer and its guard go, and the
// redundant load with it. Node prints dom once.
import "./dom.ts";
import "./list.ts";

console.log("main");
