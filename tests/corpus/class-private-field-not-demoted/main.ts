// A #private field is not an own property: no accessor define, not even one
// whose key spells the private name, may demote it into the instance's
// checked-dynamic property bag.
import { install } from "./hidden.mjs";
class Holder {
  #secret = "s";
  visible = "v";
  reveal(): string {
    return this.#secret;
  }
}
const holder = new Holder();
console.log("before", Object.keys(holder).join(","), JSON.stringify(holder), holder.reveal());
install(holder);
console.log("after", holder.reveal());
