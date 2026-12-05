// assert.ifError on a record renders the value through util.inspect's
// defaults, so the program selects scr_inspect.c's SCR_ASSERT_INSPECT_OPS
// build and the library initializer calls scr_inspect_install(). The archive
// must compile that same build: without the flag the symbol is not defined
// and an embedder cannot link the archive.
import { ifError } from "node:assert";

export function check(label: string): string {
  const value = { label, n: 7 };
  try {
    ifError(value);
    return "no throw";
  } catch (error) {
    return (error as Error).message;
  }
}
