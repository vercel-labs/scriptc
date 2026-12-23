/* The same Console options, with a sorted comparator that throws: the
 * comparator only runs because the program links the callbacks build, and its
 * throw must reach the program as a catchable exception rather than end the
 * render with a dereferenced NULL. A Map is the container whose entries are
 * rendered as key => value pairs before they are sorted. */
import { Console } from "node:console";

const sorted = (left: string, right: string): number => {
  throw new Error("boom from the comparator");
};

const instance = new Console({ stdout: process.stdout, inspectOptions: { sorted } as never });
const map = new Map<string, number>([
  ["b", 1],
  ["a", 2],
]);
const set = new Set<string>(["b", "a"]);

try {
  instance.log(map);
} catch (error: any) {
  console.log("map caught:", error.message);
}

try {
  instance.log(set);
} catch (error: any) {
  console.log("set caught:", error.message);
}
