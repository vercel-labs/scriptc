/* A Console built with inspectOptions that carries a stylize callback and a
 * sorted comparator. The instance renders through the same options reader as
 * util.inspect, so the program needs the SCR_INSPECT_CALLBACKS build of
 * scr_inspect.c even though it never names util.inspect. */
import { Console } from "node:console";

const value = { a: 1, b: [2, 3] };
const record = { b: 1, a: 2 };
const stylize = (text: string, type: string): string => `<${type}:${text}>`;
const sorted = (left: string, right: string): number => (left < right ? -1 : 1);

const styled = new Console({ stdout: process.stdout, inspectOptions: { stylize } as never });
styled.log(value);

const ordered = new Console({ stdout: process.stdout, inspectOptions: { sorted } as never });
ordered.log(record);
