/* The same throwing comparator, over a native-handle view: a URL renders
 * through the handle's view, which the console's options reach like any other
 * value. Its entries are sorted by the comparator, so the throw has to reach
 * the program as a catchable exception rather than end the render with a
 * dereferenced NULL. */
import { Console } from "node:console";

const sorted = (left: string, right: string): number => {
  throw new Error("boom from the comparator");
};

const instance = new Console({ stdout: process.stdout, inspectOptions: { sorted } as never });
const url = new URL("https://example.com/a?b=c");

try {
  instance.log(url);
} catch (error: any) {
  console.log("url caught:", error.message);
}
