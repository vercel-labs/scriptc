// module.findPackageJSON: the nearest package.json for a self-reference, a
// directory, a parent, a file and a nested package's node_modules entry, all
// resolved at build time and answered as Node answers them.
import { findPackageJSON } from "node:module";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { here, leaf } from "./nested/child.mjs";

const dir = import.meta.dirname;
const rel = (path: string | undefined): string => (path === undefined ? "undefined" : relative(dir, path));

console.log("self", rel(findPackageJSON("@corpus/fpj", import.meta.url)));
console.log("dot", rel(findPackageJSON(".", import.meta.url)));
console.log("up", rel(findPackageJSON("..", import.meta.url)));
console.log("file", rel(findPackageJSON("./nested/leaf.mjs", import.meta.url)));
console.log("dir", rel(findPackageJSON("./nested", import.meta.url)));
console.log("parent", rel(here), rel(leaf));

const pick = (first: string, second: string): string => (first.length > 0 ? first : second);
const show = (label: string, fn: () => string | undefined): void => {
  try {
    console.log(label, rel(fn()));
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    console.log(label, "throw", failure.code, failure.message);
  }
};

show("runtime spec", () => findPackageJSON(pick("@corpus/fpj", ""), import.meta.url));
show("runtime base path", () => findPackageJSON("./nested", pick(import.meta.dirname, "")));
show("runtime base url", () => findPackageJSON(pick("./nested/leaf.mjs", ""), new URL(import.meta.url)));
show("runtime both", () => findPackageJSON(pick("@corpus/fpj", ""), pick(import.meta.url, "")));
show("runtime absolute", () => findPackageJSON(pick(`${dir}/nested/leaf.mjs`, ""), import.meta.url));
show("runtime url object", () => findPackageJSON(new URL("./nested", import.meta.url), pick(import.meta.url, "")));
show("missing file", () => findPackageJSON(pick("./nope.ts", ""), import.meta.url));
show("missing package", () => findPackageJSON(pick("no-such-package", ""), import.meta.url));
show("builtin", () => findPackageJSON(pick("node:fs", ""), import.meta.url));
show("data base", () => findPackageJSON(pick("./nested", ""), pick("data:text/javascript,1", "")));
show("relative base", () => findPackageJSON(pick("./nested", ""), pick("./relative", "")));
const leafHref = new URL("./nested/leaf.mjs", import.meta.url).href;
const missingHref = new URL("./nested/nope.mjs", import.meta.url).href;
show("absolute url data base", () => findPackageJSON(pick(leafHref, ""), pick("data:text/javascript,1", "")));
show("absolute url no base", () => findPackageJSON(pick(leafHref, "")));
show("absolute url host base", () => findPackageJSON(pick(leafHref, ""), pick("file://remote.example/x.mjs", "")));
show("absolute missing host base", () =>
  findPackageJSON(pick(missingHref, ""), pick("file://remote.example/x.mjs", "")),
);
show("number base", () => findPackageJSON(pick("./nested", ""), 5 as unknown as string));
show("symbol specifier", () => findPackageJSON(Symbol("spec") as unknown as string));
show("number specifier", () => findPackageJSON(5 as unknown as string));

const scratch = mkdtempSync(join(tmpdir(), "fpj-"));
mkdirSync(join(scratch, "node_modules", "nopkg"), { recursive: true });
mkdirSync(join(scratch, "node_modules", "emptypkg"), { recursive: true });
mkdirSync(join(scratch, "node_modules", "@scope"), { recursive: true });
mkdirSync(join(scratch, "node_modules", "pkg?extra"), { recursive: true });
mkdirSync(join(scratch, "node_modules", "pkg#extra"), { recursive: true });
mkdirSync(join(scratch, "badpkg"), { recursive: true });
mkdirSync(join(scratch, "sub"), { recursive: true });
mkdirSync(join(scratch, "dirpkg"), { recursive: true });
mkdirSync(join(scratch, "nomanifest"), { recursive: true });
writeFileSync(join(scratch, "badpkg", "package.json"), "{ bad json\n");
writeFileSync(join(scratch, "badpkg", "file.mjs"), "1\n");
writeFileSync(join(scratch, "dirpkg", "package.json"), '{"name":"dirpkg"}');
writeFileSync(join(scratch, "dirpkg", "index.mjs"), "1\n");
writeFileSync(join(scratch, "nomanifest", "file.mjs"), "1\n");
writeFileSync(join(scratch, "sub", ".unexpected"), "1\n");
symlinkSync(join(scratch, "dirpkg"), join(scratch, "dirlink"));
symlinkSync(join(scratch, "dirpkg", "index.mjs"), join(scratch, "sub", "linkfile.mjs"));
const scratchBase = pathToFileURL(join(scratch, "sub", "x.mjs")).href;
const shownIn = (root: string, label: string, fn: () => string | undefined): void => {
  try {
    const answer = fn();
    console.log(label, answer === undefined ? "undefined" : String(answer).split(root).join("<tmp>"));
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    console.log(label, "throw", failure.name, failure.code, String(failure.message).split(root).join("<tmp>"));
  }
};
const shown = (label: string, fn: () => string | undefined): void => shownIn(scratch, label, fn);
const empty = String();
const objectSpecifier: any = { toString: () => { throw new Error("no"); } };
shown("dir without manifest", () => findPackageJSON(pick("emptypkg", ""), scratchBase));
shown("nopkg manifest", () => findPackageJSON(pick("nopkg", ""), scratchBase));
shown("question mark name", () => findPackageJSON(pick("pkg?extra", ""), scratchBase));
shown("hash name", () => findPackageJSON(pick("pkg#extra", ""), scratchBase));
shown("scope trailing slash", () => findPackageJSON(pick("@scope/", ""), scratchBase));
shown("empty specifier", () => findPackageJSON(pick(empty, ""), scratchBase));
shown("throwing toString", () => findPackageJSON(objectSpecifier, scratchBase));
shown("dot-prefixed name", () => findPackageJSON(pick(".unexpected", ""), scratchBase));
shown("dot-prefixed name data base", () =>
  findPackageJSON(pick(".unexpected", ""), pick("data:text/javascript,1", "")),
);
shown("dot-prefixed name https base", () =>
  findPackageJSON(pick(".unexpected", ""), pick("https://example.com/base.mjs", "")),
);
shown("dot-prefixed name node base", () =>
  findPackageJSON(pick(".unexpected", ""), pick("node:/dir/base.mjs", "")),
);
shown("relative node base", () =>
  findPackageJSON(pick("./child", ""), pick("node:/dir/base.mjs", "")),
);
shown("bare name https base", () =>
  findPackageJSON(pick("no-such-package", ""), pick("https://example.com/base.mjs", "")),
);
shown("relative custom base", () =>
  findPackageJSON(pick("./child", ""), pick("custom:/dir/base.mjs", "")),
);
shown("invalid package config", () => findPackageJSON(pick(join(scratch, "badpkg", "file.mjs"), ""), scratchBase));
shown("dir trailing slash", () => findPackageJSON(pick("../dirpkg/", ""), scratchBase));
shown("dir trailing slash no manifest", () => findPackageJSON(pick("../nomanifest/", ""), scratchBase));
shown("dir no trailing slash", () => findPackageJSON(pick("../dirpkg", ""), scratchBase));
shown("symlink dir", () => findPackageJSON(pick("../dirlink", ""), scratchBase));
shown("symlink dir trailing slash", () => findPackageJSON(pick("../dirlink/", ""), scratchBase));
shown("symlink file", () => findPackageJSON(pick("./linkfile.mjs", ""), scratchBase));
for (const encoded of ["%2f", "%2F", "%5c", "%5C"])
  shown(`encoded ${encoded}`, () => findPackageJSON(pick(`../dirpkg${encoded}index.mjs`, ""), scratchBase));
shown("empty specifier data base", () =>
  findPackageJSON(pick(empty, ""), pick("data:text/javascript,1", "")),
);
const unreadable = mkdtempSync(join(tmpdir(), "fpjbad-"));
mkdirSync(join(unreadable, "node_modules", "emptypkg"), { recursive: true });
mkdirSync(join(unreadable, "sub"), { recursive: true });
writeFileSync(join(unreadable, "package.json"), "{ bad json\n");
writeFileSync(join(unreadable, "node_modules", "emptypkg", "index.mjs"), "1\n");
shownIn(unreadable, "invalid scope config", () =>
  findPackageJSON(pick("emptypkg", ""), pathToFileURL(join(unreadable, "sub", "x.mjs")).href),
);
shownIn(unreadable, "inside node_modules", () =>
  findPackageJSON(
    pick(join(unreadable, "node_modules", "emptypkg", "index.mjs"), ""),
    pathToFileURL(join(unreadable, "sub", "x.mjs")).href,
  ),
);
shownIn(unreadable, "bare inside node_modules", () =>
  findPackageJSON(
    pick("emptypkg", ""),
    pathToFileURL(join(unreadable, "node_modules", "emptypkg", "index.mjs")).href,
  ),
);
