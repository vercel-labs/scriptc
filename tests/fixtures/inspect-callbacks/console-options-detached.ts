/* The Console built with inspectOptions above, called through its members as
 * values: the read is a dynamic key of the instance, so no call site names
 * the options reader, and the program still needs the
 * SCR_INSPECT_CALLBACKS build for the stylize callback and the sorted
 * comparator its options carry. */
import { Console } from "node:console";

const value = { a: 1, b: [2, 3] };
const record = { b: 1, a: 2 };
const stylize = (text: string, type: string): string => `<${type}:${text}>`;
const sorted = (left: string, right: string): number => (left < right ? -1 : 1);

const styled = new Console({ stdout: process.stdout, inspectOptions: { stylize } as never });
const styledLog = styled.log;
styledLog(value);

const ordered = new Console({ stdout: process.stdout, inspectOptions: { sorted } as never });
const orderedLog = ordered.log;
orderedLog(record);
