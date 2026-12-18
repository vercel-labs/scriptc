// A JavaScript package whose declaration types a rest parameter `any[]`
// (and whose JSDoc makes the function generic): the instance is called with
// values the declaration cannot describe, so the surplus arguments travel
// as one checked-dynamic array.
import { bindKey } from "tiny-bind";

const user = {
  greet(greeting, name) {
    return `${greeting} ${name}!`;
  },
};

const hello = bindKey(user, "greet", "hello");
console.log(hello("world"));
const bound = bindKey(user, "greet");
console.log(bound("hi", "there"));
console.log(bindKey.placeholder !== undefined);
