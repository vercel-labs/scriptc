// A widened parameter's missing property read through a local const and
// returned: the function's result follows the caller's value, so the return
// slot must not convert undefined back to the documented type.
import { pickLocal } from "./library.js";

console.log(pickLocal({ a: 1 }));
console.log(pickLocal({ a: 1, b: 2, c: 3 }));
