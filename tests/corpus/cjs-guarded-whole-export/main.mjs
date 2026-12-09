import dev from "guarded-export";
import orGuard from "guarded-or";
import cacheGuard from "guarded-cache";
import value from "guarded-value";
import ternary from "guarded-value-ternary";

console.log(typeof dev, dev());
console.log("or", typeof orGuard, JSON.stringify(orGuard));
console.log("cache", typeof cacheGuard, JSON.stringify(cacheGuard));
console.log("value", typeof value, JSON.stringify(value));
console.log("ternary", typeof ternary, JSON.stringify(ternary));
