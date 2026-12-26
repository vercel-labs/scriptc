/* The same two calls through inspect held as a value: `asValue` is the
 * function object inspect builds, so the call is a dynamic invocation of it
 * and its options reach the reader without a call site to name. A program
 * whose only inspect call is this one must still link the callbacks build. */
import { inspect } from "node:util";

const value = { a: 1, b: [2, 3] };
const record = { b: 1, a: 2 };
const stylize = (text: string, type: string): string => `<${type}:${text}>`;
const sorted = (left: string, right: string): number => (left < right ? -1 : 1);

const asValue = inspect;
console.log(asValue(value, { stylize } as never));
console.log(asValue(record, { sorted } as never));
