// A package's "exports" map defines its public subpaths: only-entry ships
// private.js but exports only ".", so loading "only-entry/private" fails the
// way Node's loader fails it. require.resolve reports the same loader failures
// with the same codes for a hidden subpath, an invalid exports target, an
// unparsable package.json, and an imports specifier the package does not map.
import * as entry from "only-entry";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
console.log(entry.value);

const check = (label: string, run: () => unknown): void => {
  try {
    run();
    console.log(`${label} ok`);
  } catch (error) {
    const failure = error as { name: string; code: string };
    console.log(`${label} ${failure.name} ${failure.code}`);
  }
};

check("subpath", () => require.resolve("only-entry/private"));
check("target", () => require.resolve("bad-target"));
check("config", () => require.resolve("bad-config"));
check("imports", () => require.resolve("#missing"));

const hiddenSpecifier = "only-entry/private";
try {
  const hidden = (await import(hiddenSpecifier)) as { privateEntry: string };
  console.log("dynamic", hidden.privateEntry);
} catch (error) {
  const failure = error as { name: string; code: string };
  console.log(`dynamic ${failure.name} ${failure.code}`);
}
