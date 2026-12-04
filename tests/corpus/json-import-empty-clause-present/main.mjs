// An empty import clause with the attribute loads exactly like a
// default import: nothing binds, the module is fetched and accepted.
import {} from "./data.json" with { type: "json" };

console.log("ok");
