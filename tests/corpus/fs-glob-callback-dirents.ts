/** Tests fs.glob callback Dirent entries with runtime withFileTypes options and exclude callbacks. */
import * as net from "node:net";
import { execFileSync } from "node:child_process";
import { glob, globSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const parent = mkdtempSync(join(tmpdir(), "scriptc-glob-dirents-"));
const root = join(parent, "proj");
mkdirSync(join(root, "d/sub"), { recursive: true });
for (const file of ["a.ts", "b.txt", "d/c.ts", "d/sub/e.ts"]) writeFileSync(join(root, file), "");
let links = true;
try {
  symlinkSync("d", join(root, "link"), "dir");
} catch {
  links = false;
}
const posix = process.platform !== "win32";
if (posix) execFileSync("mkfifo", [join(root, "fifo")]);
const server = posix ? net.createServer() : null;
if (server) {
  await new Promise<void>((listening) => server.listen(join(root, "sock"), () => listening()));
}
process.chdir(root);

const untyped = (value: unknown): any => value;
const mask = (path: string): string =>
  path.startsWith(root)
    ? `<root>${path.slice(root.length)}`
    : path.startsWith(parent)
      ? `<tmp>${path.slice(parent.length)}`
      : path;
const kind = (row: any): string =>
  row.isFile()
    ? "f"
    : row.isDirectory()
      ? "d"
      : row.isSymbolicLink()
        ? "l"
        : row.isFIFO()
          ? "p"
          : row.isSocket()
            ? "s"
            : row.isBlockDevice()
              ? "b"
              : row.isCharacterDevice()
                ? "c"
                : "-";
const flags = (row: any): string =>
  [
    row.isFile(),
    row.isDirectory(),
    row.isSymbolicLink(),
    row.isFIFO(),
    row.isSocket(),
    row.isBlockDevice(),
    row.isCharacterDevice(),
  ]
    .map((value) => (value ? "1" : "0"))
    .join("");
const describe = (rows: any[]): string =>
  rows.map((row) => `${row.name}:${mask(row.parentPath)}:${kind(row)}`).join(" ");

const steps: (() => void)[] = [
  () =>
    glob("*", untyped({ withFileTypes: true }), (err: any, rows: any) => {
      console.log("special callback", err, rows.map((row: any) => `${row.name}:${flags(row)}`).join(" "));
      console.log(
        "special sync",
        globSync("*", { withFileTypes: true })
          .map((row) => `${row.name}:${flags(row)}`)
          .join(" "),
      );
      console.log(
        "special literal",
        globSync("fifo", { withFileTypes: true })
          .map((row) => `${row.name}:${flags(row)}`)
          .join(","),
        globSync("sock", { withFileTypes: true })
          .map((row) => `${row.name}:${flags(row)}`)
          .join(","),
      );
      steps.shift()?.();
    }),
  () => glob("**", untyped({ withFileTypes: true }), (err: any, rows: any) => next("default cwd", err, rows)),
  () => glob("*", untyped({ withFileTypes: true, cwd: "d" }), (err: any, rows: any) => next("relative cwd", err, rows)),
  () => glob("*.ts", untyped({ withFileTypes: true, cwd: root }), (err: any, rows: any) => next("absolute cwd", err, rows)),
  () => {
    const seen: string[] = [];
    glob(
      "**",
      untyped({
        withFileTypes: true,
        exclude: (entry: any) => {
          seen.push(`${entry.name}:${kind(entry)}`);
          return entry.name === "b.txt";
        },
      }),
      (err: any, rows: any) => next(`exclude function saw ${seen.join(" ")}`, err, rows),
    );
  },
  () =>
    glob("**/*.ts", untyped({ withFileTypes: true, exclude: ["d/sub/**"] }), (err: any, rows: any) =>
      next("exclude patterns", err, rows),
    ),
  () =>
    glob(
      "**",
      untyped({
        withFileTypes: true,
        exclude: () => {
          throw new Error("dirent exclude failed");
        },
      }),
      (err: any, rows: any) => next("exclude throws", err, rows),
    ),
  () =>
    glob("**/*.ts", untyped({ withFileTypes: false }), (err: any, rows: any) => {
      console.log("strings", err, rows.join(" "));
      steps.shift()?.();
    }),
  () => {
    const order: string[] = [];
    glob(
      "**/*.ts",
      untyped({
        withFileTypes: true,
        exclude: (entry: any) => {
          order.push(`exclude ${entry.name}`);
          return false;
        },
      }),
      () => {
        order.push("callback");
        console.log("ordering direct", order.join(" "));
        steps.shift()?.();
      },
    );
    order.push("returned");
  },
  () => finish(),
];

function next(label: string, err: NodeJS.ErrnoException | null, rows: any): void {
  if (rows === undefined) {
    console.log(label, err ? `error ${err.message}` : null, "no rows");
  } else {
    console.log(label, err ? `error ${err.message}` : null, describe(rows));
    const row = rows[0];
    console.log("keys", Object.keys(row).join(","), JSON.stringify({ name: row.name, parentPath: mask(row.parentPath) }));
  }
  steps.shift()?.();
}

function finish(): void {
  server?.close();
  process.chdir(tmpdir());
  rmSync(parent, { recursive: true, force: true });
  console.log("links", links, "posix", posix, "done");
}

steps.shift()?.();
