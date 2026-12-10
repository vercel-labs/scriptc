import { count, bump, combined } from "./a.js";
import { readCount } from "./b.js";
console.log(count, readCount());
bump();
console.log(count, readCount(), combined());
