// A glob exclude callback combined with withFileTypes is refused even when
// the options type declares it as an optional property, whose type is a
// union of the callback and the pattern array.
import { globSync, type Dirent } from "node:fs";

interface Options {
  withFileTypes: true;
  exclude?: (entry: Dirent) => boolean;
}

const options: Options = {
  withFileTypes: true,
  exclude: (entry) => entry.name.startsWith("."),
};

globSync("*", options);

// The pattern-array arm of that union is lowerable, so a pattern array typed
// through a declared union is not refused.
interface UnionOptions {
  withFileTypes: true;
  exclude?: ((entry: Dirent) => boolean) | readonly string[];
}

const unionOptions: UnionOptions = {
  withFileTypes: true,
  exclude: ["**/*.md"],
};

console.log(globSync("**", unionOptions).length);
