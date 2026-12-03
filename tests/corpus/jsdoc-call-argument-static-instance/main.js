// A declaration file can describe a static and an instance method of the
// same name with different parameter types. The call's resolved signature
// names one of them, and only that member's parameter follows the value the
// caller passes; the other keeps its documented storage.
import { Store } from "./lib.js";

const partial = { a: 1 };
const store = new Store();
console.log(store.describe(partial));
console.log(Store.describe(partial));
console.log(store.describe({ a: 1, b: 2, c: 3 }));
console.log(Store.describe({ a: 1, b: 2, c: 3 }));
