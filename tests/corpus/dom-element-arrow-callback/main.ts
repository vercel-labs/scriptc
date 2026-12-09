// A page passes an inline arrow and a named function whose parameter is the
// browser's HTMLInputElement to a framework whose declarations name the DOM
// library. The framework's JavaScript hands the callback the element object
// it was given: the element belongs to the runtime, so its type is a
// checked-dynamic value, and the element's value reads and writes through
// the checked-dynamic tier. A cast inside an inline arrow, as an event
// callback does with its target, is the same type. Node erases the
// annotations and reads and writes the same objects.
import { onInput, onTarget } from "./fw.js";

console.log(
  onInput((el: HTMLInputElement) => {
    el.value = "typed";
    return el.value;
  }),
);

function read(el: HTMLInputElement): string {
  return el.value;
}
console.log(onInput(read));

console.log(onTarget((target) => (target as HTMLInputElement).value));
