// The only probe for an inline Writable option hook is an `in` expression on
// a checked-dynamic view. Node stores the option as an own instance property,
// so both the literal and the unfolded key are present.
import { Writable } from "stream";

const w: any = new Writable({
  write(chunk: any, enc: any, cb: () => void) {
    cb();
  },
});
console.log("_write" in w);
const key: string = "_write";
console.log(key in w);
