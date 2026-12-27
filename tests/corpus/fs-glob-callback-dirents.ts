/** Tests fs.glob Dirent kinds, its stored-value form, exclude callbacks, and its argument checks. */
import * as net from "node:net";
import { execFileSync } from "node:child_process";
import { glob, globSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "scriptc-glob-dirents-"));
mkdirSync(join(root, "d/sub"), { recursive: true });
for (const file of ["a.ts", "b.txt", "d/c.ts", "d/sub/e.ts"]) writeFileSync(join(root, file), "");
try {
  symlinkSync("d", join(root, "link"), "dir");
} catch {}
const posix = process.platform !== "win32";
if (posix) execFileSync("mkfifo", [join(root, "fifo")]);
const server = posix ? net.createServer() : null;
if (server) await new Promise<void>((listening) => server.listen(join(root, "sock"), () => listening()));
process.chdir(root);

const any = (value: unknown): any => value;
const stored = [glob][0];
const mask = (value: string): string => value.split(root).join("<root>").split(basename(root)).join("<base>");
const kind = (row: any): string =>
  [row.isFile(), row.isDirectory(), row.isSymbolicLink(), row.isFIFO(), row.isSocket(), row.isBlockDevice(), row.isCharacterDevice()]
    .map((value) => (value ? "1" : "0"))
    .join("");
const list = (items: any[]): string => items.map((row) => `${row.name}:${kind(row)}`).join(" ");
const rows = (items: any[]): string => items.map((row) => `${mask(row.name)}:${mask(row.parentPath)}`).join(" ");
const queue: (() => void)[] = [];
const next = (): void => queue.shift()?.();

queue.push(
  () => {
    glob("*", any({ withFileTypes: true }), (err: any, items: any) => {
      console.log("special callback", err, list(items));
      console.log("special sync", list(globSync("*", { withFileTypes: true })));
      if (posix) {
        console.log(
          "special literal",
          kind(globSync("fifo", { withFileTypes: true })[0]),
          kind(globSync("sock", { withFileTypes: true })[0]),
          kind(globSync("/dev/null", { withFileTypes: true })[0]),
        );
      }
      next();
    });
  },
  () => {
    const seen: string[] = [];
    glob(
      "**",
      any({
        withFileTypes: true,
        exclude: (entry: any) => {
          seen.push(`${mask(entry.name)}:${kind(entry)}:${mask(entry.parentPath)}`);
          return entry.name === "b.txt";
        },
      }),
      (err: any, items: any) => {
        console.log("exclude dirent", err, rows(items), seen.join(" "));
        next();
      },
    );
  },
  () => {
    glob("**/*.ts", any({ withFileTypes: true, exclude: ["d/sub/**"] }), (err: any, items: any) => {
      console.log("exclude patterns", err, rows(items));
      glob(
        "**",
        any({
          withFileTypes: true,
          exclude: () => {
            throw new Error("dirent exclude failed");
          },
        }),
        (throwErr: any, thrown: any) => {
          console.log("exclude throws", throwErr && throwErr.message, thrown);
          next();
        },
      );
    });
  },
  () => {
    console.log("stored shape", typeof stored, stored.length, stored.name);
    stored("**/*.ts", { cwd: "d" }, (cwdErr: any, files: any) => {
      console.log("stored cwd", cwdErr, files.join(" "));
      stored("**/*.ts", any({ exclude: (name: string) => name.includes("sub") }), (fltErr: any, filtered: any) => {
        console.log("stored filter", fltErr, filtered.join(" "));
        stored(
          "**",
          any({
            exclude: () => {
              throw new Error("stored exclude failed");
            },
          }),
          (seErr: any, seOut: any) => {
            console.log("stored throws", seErr && seErr.message, seOut);
            const order: string[] = [];
            stored(
              ["a*.ts", "d/*.ts"],
              any({
                withFileTypes: true,
                exclude: (entry: any) => {
                  order.push(`exclude ${entry.name}`);
                  return false;
                },
              }),
              (err: any, items: any) => {
                order.push("callback");
                console.log("stored ordering", err, order.join(" "), rows(items));
                next();
              },
            );
            order.push("returned");
          },
        );
      });
    });
  },
  () => {
    for (const [name, run] of [
      ["bad pattern", () => stored(any(42), () => {})],
      ["no callback", () => any(stored)("*.ts")],
    ] as [string, () => unknown][]) {
      try {
        console.log(name, JSON.stringify(run()));
      } catch (error) {
        const e = error as NodeJS.ErrnoException;
        console.log(name, e.name, e.code);
      }
    }
    next();
  },
  () => {
    server?.close();
    process.chdir(tmpdir());
    rmSync(root, { recursive: true, force: true });
    console.log("done");
  },
);

next();
