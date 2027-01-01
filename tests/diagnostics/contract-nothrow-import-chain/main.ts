// A violation in an imported module: the chain names the source functions
// and the file each call sits in, never the compiler's module ids.
import { truncate } from "./text.ts";

const names = ["alpha", undefined] as unknown as string[];
names.forEach((name) => {
  const alias = name;
  console.log(truncate(alias, 4));
});
