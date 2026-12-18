import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { namedLinkInputDependencies } from "./link-inputs.js";

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "scriptc-link-inputs-"));
  roots.push(root);
  return root;
}

function file(root: string, name: string, contents: string = ""): string {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
  return path;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A thin archive the host's `ar` can write: the format records member paths
 * and stores no member content. */
function thinArchiveSupported(): boolean {
  try {
    const root = scratch();
    file(root, "member.o", "member\n");
    execFileSync("ar", ["crsT", join(root, "probe.a"), "member.o"], {
      cwd: root,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

const THIN_ARCHIVE = thinArchiveSupported();

/** A 60-byte ar member header: the name, the size in decimal, and the trailer
 * ar writes, which is a backtick and a newline. */
function archiveHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(60, 0x20);
  header.write(name, 0, "latin1");
  header.write(String(size), 48, "latin1");
  header.write("`\n", 58, "latin1");
  return header;
}

test("a linker script names the scripts it includes and the inputs it adds", async () => {
  const root = scratch();
  const absObject = file(root, "objects/abs.o");
  const needed = file(root, "objects/needed.so");
  const sibling = file(root, "objects/sibling.o");
  const relative = file(root, "relative.o");
  const included = file(root, "nested/inner.ld", `INPUT ( ${sibling} )\n`);
  const script = file(
    root,
    "main.ld",
    [
      "/* A comment naming a file that is not an input: missing.o */",
      'INCLUDE "nested/inner.ld"',
      `INPUT( ${absObject} relative.o )`,
      "SECTIONS { .text : { *(.text) *(.rodata) } }",
      `GROUP ( relative.o AS_NEEDED ( ${needed} ) )`,
      "",
    ].join("\n"),
  );

  expect(await namedLinkInputDependencies([script], { cwd: root })).toEqual(
    [absObject, included, needed, sibling, relative].sort(),
  );
});

test("every list in a script names its files", async () => {
  const root = scratch();
  const first = file(root, "first.o");
  const second = file(root, "second.o");
  const third = file(root, "third.o");
  const script = file(
    root,
    "script.ld",
    `INPUT ( ${first} ) GROUP ( ${second} ) STARTUP ( ${third} )\n`,
  );

  expect(await namedLinkInputDependencies([script], { cwd: root })).toEqual(
    [first, second, third].sort(),
  );
});

test("SEARCH_DIR and -l names resolve to the files they select", async () => {
  const root = scratch();
  const library = file(root, "lib/libfoo.so");
  const searched = file(root, "lib/libsearch.a");
  const script = file(
    root,
    "inputs/link.ld",
    [
      "SEARCH_DIR( ../lib )",
      "INPUT ( -lfoo -l:libfoo.so -lsearch )",
      "GROUP ( -lmissing )",
      "",
    ].join("\n"),
  );

  expect(await namedLinkInputDependencies([script], { cwd: root })).toEqual(
    [library, searched].sort(),
  );
});

test("an INCLUDEd script resolves its names through the includer's SEARCH_DIR", async () => {
  const root = scratch();
  const library = file(root, "lib/libfoo.so");
  const inner = file(root, "scripts/inner.ld", "INPUT ( -lfoo )\n");
  const outer = file(root, "scripts/main.ld", 'SEARCH_DIR( ../lib )\nINCLUDE "inner.ld"\n');

  expect(await namedLinkInputDependencies([outer], { cwd: root })).toEqual([inner, library].sort());
});

test("a SEARCH_DIR in an INCLUDEd script resolves a later INCLUDE in its parent", async () => {
  const root = scratch();
  const extra = file(root, "libs/extra.ld", "INPUT ( extra.o )\n");
  const extraObject = file(root, "libs/extra.o");
  const child = file(root, "scripts/child.ld", "SEARCH_DIR( ../libs )\n");
  const parent = file(root, "scripts/main.ld", 'INCLUDE "child.ld"\nINCLUDE "extra.ld"\n');

  expect(await namedLinkInputDependencies([parent], { cwd: root })).toEqual(
    [child, extra, extraObject].sort(),
  );
});

test("an input another input includes is not reported as a named file", async () => {
  const root = scratch();
  const first = file(root, "first.ld", 'INCLUDE "second.ld"\nINPUT ( first.o )\n');
  const second = file(root, "second.ld", 'INCLUDE "first.ld"\nINPUT ( second.o )\n');
  const firstObject = file(root, "first.o");
  const secondObject = file(root, "second.o");

  expect(await namedLinkInputDependencies([first, second], { cwd: root })).toEqual(
    [firstObject, secondObject].sort(),
  );
});

test("a script included through two includers keeps every search directory", async () => {
  const root = scratch();
  const library = file(root, "lib/libfoo.so");
  const shared = file(root, "shared/inner.ld", "INPUT ( -lfoo )\n");
  const plain = file(root, "plain.ld", 'INCLUDE "shared/inner.ld"\n');
  const searching = file(root, "search.ld", 'SEARCH_DIR( lib )\nINCLUDE "shared/inner.ld"\n');

  expect(await namedLinkInputDependencies([plain, searching], { cwd: root })).toEqual(
    [shared, library].sort(),
  );
});

test.skipIf(!THIN_ARCHIVE)("a thin archive names its external members", async () => {
  const root = scratch();
  const member = file(root, "members/member.o", "member\n");
  const second = file(root, "other/second.o", "second\n");
  const archive = join(root, "libthin.a");
  execFileSync("ar", ["crsT", archive, "members/member.o", second], { cwd: root, stdio: "ignore" });
  const elsewhere = scratch();

  expect(await namedLinkInputDependencies([archive], { cwd: elsewhere })).toEqual(
    [member, second].sort(),
  );
});

test.skipIf(!THIN_ARCHIVE)("a thin archive names members whose names are not ASCII", async () => {
  const root = scratch();
  // A short name stays in the member header; a name longer than the 16-byte
  // field goes to the long-name table. Both are the bytes of the path.
  const short = file(root, "mé.o", "short\n");
  const long = file(root, "mémbers/mémber.o", "long\n");
  const archive = join(root, "libthin-utf8.a");
  execFileSync("ar", ["crsT", archive, "mé.o", "mémbers/mémber.o"], {
    cwd: root,
    stdio: "ignore",
  });

  expect(await namedLinkInputDependencies([archive], { cwd: root })).toEqual([short, long].sort());
});

test("a thin member of another archive records the containing archive", async () => {
  const root = scratch();
  const plain = file(root, "libplain.a", "!<arch>\n");
  // A thin archive header whose member is `libplain.a(m.o)`: the member's
  // content is in the containing archive, not in the thin archive.
  const header = Buffer.alloc(60, 0x20);
  header.write("libplain.a(m.o)", 0, "latin1");
  header.write("0", 16, "latin1");
  header.write("0", 28, "latin1");
  header.write("0", 34, "latin1");
  header.write("644", 40, "latin1");
  header.write("1", 48, "latin1");
  header.write("`\n", 58, "latin1");
  const archive = join(root, "libthin.a");
  writeFileSync(archive, Buffer.concat([Buffer.from("!<thin>\n"), header]));

  expect(await namedLinkInputDependencies([archive], { cwd: root })).toEqual([plain]);
});

test("an odd-sized symbol table or long-name table is followed by its alignment pad", async () => {
  const root = scratch();
  // The long name is longer than the 16-byte header field, so it lives in the
  // `//` table. An entry is the name plus the `/` and newline ar appends, and
  // here that leaves both that entry and the table at an odd size.
  const member = file(root, "members/oddname.o", "member\n");
  const longNames = Buffer.from("members/oddname.o/\n", "latin1");
  const symbols = Buffer.from("odd", "latin1");
  expect(longNames.length % 2).toBe(1);
  expect(symbols.length % 2).toBe(1);
  // Each section's data is padded with one byte when its size is odd, so the
  // next header starts at an even offset. Reading the member proves the
  // parser lands on the `/0` header that names it.
  const archive = join(root, "libthin-padded.a");
  writeFileSync(
    archive,
    Buffer.concat([
      Buffer.from("!<thin>\n"),
      archiveHeader("/", symbols.length),
      symbols,
      Buffer.from("\n"), // the symbol table's pad
      archiveHeader("//", longNames.length),
      longNames,
      Buffer.from("\n"), // the long-name table's pad
      archiveHeader("/0", 0),
    ]),
  );

  expect(await namedLinkInputDependencies([archive], { cwd: root })).toEqual([member]);
});

test.skipIf(!THIN_ARCHIVE)(
  "a thin archive built from a regular archive names the archive",
  async () => {
    const root = scratch();
    file(root, "member.o", "member\n");
    const plain = join(root, "libplain.a");
    execFileSync("ar", ["crs", plain, "member.o"], { cwd: root, stdio: "ignore" });
    const archive = join(root, "libthin.a");
    try {
      execFileSync("ar", ["crsT", archive, "libplain.a"], { cwd: root, stdio: "ignore" });
    } catch {
      return; // this ar refuses a regular archive as a thin member
    }

    expect(await namedLinkInputDependencies([archive], { cwd: root })).toContain(plain);
  },
);

test.skipIf(!THIN_ARCHIVE)(
  "a thin archive built from an archive in a subdirectory names that archive",
  async () => {
    const root = scratch();
    const member = file(root, "sub/member.o", "member\n");
    const plain = join(root, "sub", "libplain.a");
    execFileSync("ar", ["crs", plain, "member.o"], { cwd: join(root, "sub"), stdio: "ignore" });
    const archive = join(root, "libthin.a");
    try {
      execFileSync("ar", ["crsT", archive, "sub/libplain.a"], { cwd: root, stdio: "ignore" });
    } catch {
      return; // this ar refuses a regular archive as a thin member
    }

    expect(await namedLinkInputDependencies([archive], { cwd: root })).toContain(plain);
    expect(await namedLinkInputDependencies([archive], { cwd: root })).not.toContain(member);
  },
);

test("a regular archive and an object file name nothing", async () => {
  const root = scratch();
  const member = file(root, "member.o", "member\n");
  const archive = join(root, "libplain.a");
  execFileSync("ar", ["crs", archive, member], { cwd: root, stdio: "ignore" });
  const object = file(root, "object.o", "\x7fELF\u0002\u0001\u0001\u0000");

  expect(await namedLinkInputDependencies([archive, object], { cwd: root })).toEqual([]);
});

test("names that do not exist are left out", async () => {
  const root = scratch();
  const existing = file(root, "existing.o");
  const script = file(
    root,
    "script.ld",
    ['INCLUDE "missing.ld"', "INPUT ( missing.o existing.o )", ""].join("\n"),
  );

  expect(await namedLinkInputDependencies([script], { cwd: root })).toEqual([existing]);
});

test("a file under an excluded root is not recorded", async () => {
  const root = scratch();
  const staged = join(root, "staged");
  const owned = file(staged, "owned.o");
  const other = file(root, "other.o");
  const script = file(root, "script.ld", `INPUT ( ${owned} ${other} )\n`);

  expect(
    await namedLinkInputDependencies([script], { cwd: root, excludedRoots: [staged] }),
  ).toEqual([other]);
});

test("naming more files than allowed keeps the proof unpublished", async () => {
  const root = scratch();
  const first = file(root, "first.o");
  const second = file(root, "second.o");
  const script = file(root, "script.ld", `INPUT ( ${first} ${second} )\n`);

  await expect(namedLinkInputDependencies([script], { cwd: root, maxFiles: 1 })).rejects.toThrow(
    /names more than 1 files/,
  );
});
