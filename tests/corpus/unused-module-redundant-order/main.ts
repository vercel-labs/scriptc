// The other order: list.ts loads dom.ts first, so the load is real and
// list.ts's initializer must stay.
import "./list.ts";
import "./dom.ts";

console.log("main");
