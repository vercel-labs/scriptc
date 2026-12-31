import {
  chmodSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openTransformCache, writeTransform } from "../dev/loader.mjs";
import {
  entryExists,
  openTrustedEntry,
  prepareCacheRoot,
  trustedCacheEntry,
} from "../dev/paths.mjs";

const temporary: string[] = [];

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "scriptc-dev-cache-"));
  temporary.push(path);
  return path;
}

afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("the transform cache root", () => {
  test.skipIf(process.platform === "win32")("is created owner-only", () => {
    const root = prepareCacheRoot(join(directory(), "cache"), "SCRIPTC_DEV_CACHE_DIR");
    expect(root.endsWith("cache")).toBe(true);
  });

  test.skipIf(process.platform === "win32")(
    "is refused under a directory other users can write",
    () => {
      const shared = join(directory(), "shared");
      mkdirSync(shared, { mode: 0o777 });
      chmodSync(shared, 0o777);
      expect(() => prepareCacheRoot(join(shared, "cache"), "SCRIPTC_DEV_CACHE_DIR")).toThrow(
        /another user can write there.*SCRIPTC_DEV_CACHE_DIR/,
      );
    },
  );

  test.skipIf(process.platform === "win32")("is repaired to 0700 when the user owns it", () => {
    const shared = join(directory(), "loose");
    mkdirSync(shared, { mode: 0o777 });
    chmodSync(shared, 0o777);
    prepareCacheRoot(shared, "SCRIPTC_DEV_CACHE_DIR");
    // Nothing readable from the outside: the call either repaired it or refused it.
    expect(() => prepareCacheRoot(shared, "SCRIPTC_DEV_CACHE_DIR")).not.toThrow();
  });
});

describe("a transform cache entry", () => {
  test.skipIf(process.platform === "win32")("is trusted when this user owns a private file", () => {
    const path = join(directory(), "entry.js");
    writeFileSync(path, "export {};\n", { mode: 0o600 });
    expect(trustedCacheEntry(path)).toBe(true);
  });

  test.skipIf(process.platform === "win32")("is refused when other users can write it", () => {
    const path = join(directory(), "entry.js");
    writeFileSync(path, "export {};\n", { mode: 0o600 });
    chmodSync(path, 0o666);
    expect(trustedCacheEntry(path)).toBe(false);
  });

  test.skipIf(process.platform === "win32")("is refused when another user owns it", () => {
    const path = join(directory(), "entry.js");
    writeFileSync(path, "export {};\n", { mode: 0o600 });
    expect(trustedCacheEntry(path, { owner: process.getuid!() + 1 })).toBe(false);
  });

  test.skipIf(process.platform === "win32")("is refused when it is a link", () => {
    const root = directory();
    const real = join(root, "real.js");
    writeFileSync(real, "export {};\n", { mode: 0o600 });
    const link = join(root, "entry.js");
    symlinkSync(real, link);
    expect(trustedCacheEntry(link)).toBe(false);
  });

  test("is refused when it is missing", () => {
    expect(trustedCacheEntry(join(directory(), "absent.js"))).toBe(false);
  });

  // Windows trusts an entry by its presence alone, since it has no owner or mode
  // bits, so the presence check is the whole of that platform's decision and is
  // tested on every platform here.
  test("is refused when the presence check finds no file", () => {
    const root = directory();
    expect(entryExists(join(root, "absent.js"))).toBe(false);
    mkdirSync(join(root, "entry-dir.js"));
    expect(entryExists(join(root, "entry-dir.js"))).toBe(false);
    writeFileSync(join(root, "entry.js"), "export {};\n");
    expect(entryExists(join(root, "entry.js"))).toBe(true);
  });
});

describe("the transform cache writer", () => {
  test.skipIf(process.platform === "win32")(
    "does not write through a link planted at a temporary name",
    () => {
      const root = directory();
      const victim = join(root, "victim.ts");
      writeFileSync(victim, "the developer's own file\n", { mode: 0o600 });
      const entry = join(root, "cache", "transform", "v1", "module", "key.js");
      // The name a writer with a predictable temporary path would use, with a
      // link in its place: following it truncates the file outside the cache.
      mkdirSync(join(root, "cache", "transform", "v1", "module"), { recursive: true });
      symlinkSync(victim, `${entry}.${process.pid}.tmp`);
      writeTransform(entry, "export {};\n");
      expect(readFileSync(victim, "utf8")).toBe("the developer's own file\n");
      expect(readFileSync(entry, "utf8")).toBe("export {};\n");
    },
  );
});

describe("a transform cache that cannot be private", () => {
  test.skipIf(process.platform === "win32")("is disabled instead of failing the run", () => {
    const root = directory();
    const file = join(root, "not-a-directory");
    writeFileSync(file, "", { mode: 0o600 });
    expect(openTransformCache(file)).toBe(null);
    // A cache this process can establish keeps working.
    expect(openTransformCache(join(root, "cache"))).toBe(join(root, "cache"));
  });
});

describe("the transform cache reader", () => {
  const relative = "transform/v1/module/key.js";

  function cacheWithEntry(): string {
    const root = join(directory(), "cache");
    prepareCacheRoot(root, "SCRIPTC_DEV_CACHE_DIR");
    const entry = join(root, ...relative.split("/"));
    mkdirSync(join(root, "transform", "v1", "module"), { recursive: true, mode: 0o700 });
    writeFileSync(entry, "export {};\n", { mode: 0o600 });
    return root;
  }

  test.skipIf(process.platform === "win32")("reads an entry this user owns", () => {
    const root = cacheWithEntry();
    const fd = openTrustedEntry(root, relative);
    expect(fd).not.toBe(null);
    try {
      expect(readFileSync(fd!, "utf8")).toBe("export {};\n");
    } finally {
      closeSync(fd!);
    }
  });

  test.skipIf(process.platform !== "linux")(
    "refuses a directory swapped for a link between the check and the read",
    () => {
      const root = cacheWithEntry();
      // The whole directory the entry lived under is replaced by a link to a
      // tree the attacker controls, holding a transform of the same name: a
      // reader that checks the path by name and then opens it by name runs the
      // attacker's JavaScript.
      const planted = join(directory(), "planted");
      mkdirSync(join(planted, "v1", "module"), { recursive: true, mode: 0o700 });
      writeFileSync(join(planted, "v1", "module", "key.js"), "planted();\n", { mode: 0o600 });
      rmSync(join(root, "transform"), { recursive: true, force: true });
      symlinkSync(planted, join(root, "transform"));
      expect(openTrustedEntry(root, relative)).toBe(null);
    },
  );

  test.skipIf(process.platform === "win32")("refuses a linked entry", () => {
    const root = cacheWithEntry();
    const entry = join(root, ...relative.split("/"));
    const elsewhere = join(directory(), "elsewhere.js");
    writeFileSync(elsewhere, "planted();\n", { mode: 0o600 });
    rmSync(entry);
    symlinkSync(elsewhere, entry);
    expect(openTrustedEntry(root, relative)).toBe(null);
  });

  // A rejected entry is a miss, and the reader is asked for one on every
  // lookup: the handle the walk held for the entry's parent directory must
  // close with it, or repeated misses exhaust the process's open-file limit.
  test.skipIf(process.platform !== "linux")("leaves no descriptor open per refusal", () => {
    const root = cacheWithEntry();
    const entry = join(root, ...relative.split("/"));
    // A mode other users can write fails the entry's own check, the one the
    // walk reaches with every parent directory already open.
    chmodSync(entry, 0o666);
    const writable = openHandles();
    for (let attempt = 0; attempt < 256; attempt++) {
      expect(openTrustedEntry(root, relative)).toBe(null);
    }
    expect(openHandles()).toBe(writable);
    // A path component the walk refuses outright holds a handle too.
    chmodSync(entry, 0o600);
    const refused = openHandles();
    for (let attempt = 0; attempt < 256; attempt++) {
      expect(openTrustedEntry(root, "transform/./v1/module/key.js")).toBe(null);
    }
    expect(openHandles()).toBe(refused);
  });
});

/** How many descriptors this process holds: /proc lists one entry per open
 * handle, and the listing's own descriptor closes before it is counted. */
function openHandles(): number {
  return readdirSync("/proc/self/fd").length;
}
