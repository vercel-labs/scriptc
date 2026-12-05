// A NoThrow function may read a module const arrow declared before any
// statement that runs code; a const whose declaration follows a top-level
// call keeps JavaScript's temporal dead zone (the read throws, the handler
// answers 0, and later reads answer the value).
import type { NoThrow } from "@scriptc/types";

const helper = (): NoThrow<number> => 1;
function viaHelper(): NoThrow<number> {
  return helper();
}
console.log(viaHelper());

function early(): NoThrow<number> {
  try {
    return late();
  } catch {
    return 0;
  }
}
console.log(early());
const late = (): NoThrow<number> => 1;
console.log(early());
