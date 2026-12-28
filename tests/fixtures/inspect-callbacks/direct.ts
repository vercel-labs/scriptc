/* util.inspect over options the program passes at run time, carrying a stylize
 * callback and a sorted comparator, called directly. The callbacks run
 * JavaScript through the checked-dynamic tier, so they belong to the
 * SCR_INSPECT_CALLBACKS build of scr_inspect.c. The options are cast because
 * the ambient InspectOptions declares neither `stylize` nor `sorted`; that is
 * what an untyped caller (JavaScript, or a library that builds options at run
 * time) does. */
import { inspect } from "node:util";

const value = { a: 1, b: [2, 3] };
const record = { b: 1, a: 2 };
const stylize = (text: string, type: string): string => `<${type}:${text}>`;
const sorted = (left: string, right: string): number => (left < right ? -1 : 1);

console.log(inspect(value, { stylize } as never));
console.log(inspect(record, { sorted } as never));
