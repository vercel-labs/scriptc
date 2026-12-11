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
