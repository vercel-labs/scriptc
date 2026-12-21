/** Tests fs.glob callback cwd capture, AsyncLocalStorage propagation, stored values, and deleted-cwd errors. */
import { AsyncLocalStorage } from "node:async_hooks";
import { glob, globSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const parent = mkdtempSync(join(tmpdir(), "scriptc-glob-context-"));
const root = join(parent, "root");
const other = join(parent, "other");
mkdirSync(join(root, "d/sub"), { recursive: true });
mkdirSync(join(other, "d/sub"), { recursive: true });
mkdirSync(join(root, "a"), { recursive: true });
mkdirSync(join(other, "b"), { recursive: true });
for (const file of ["a.ts", "d/b.ts", "a/one.txt"]) writeFileSync(join(root, file), "");
for (const file of ["a.ts", "d/b.ts", "d/sub/c.ts", "b/two.txt"]) writeFileSync(join(other, file), "");
process.chdir(root);

const any = (value: unknown): any => value;
const mask = (value: string): string => value.split(parent).join("");
const rows = (list: any[]): string => list.map((row) => `${mask(row.name)}:${mask(row.parentPath)}`).join(" ");
const store = new AsyncLocalStorage();
const label = (): string => any(store.getStore())?.label ?? "none";
const stored = [glob][0];
const code = (error: any): any => error && [error.code, error.syscall, error.errno, error.message];
const queue: (() => void)[] = [];
const next = (): void => queue.shift()?.();
const deferred = (name: string, pattern: any, options: any, move: string): void => {
  glob(pattern, options, (err: any, list: any) => {
    process.chdir(root);
    console.log(name, err, rows(list));
    next();
  });
  process.chdir(move);
};

queue.push(
  () => deferred("default cwd", "*.ts", any({ withFileTypes: true }), other),
  () => deferred("relative cwd", "*.ts", any({ withFileTypes: true, cwd: "d" }), other),
  () => deferred("subdirectory", "d/*.ts", any({ withFileTypes: true }), other),
  () => {
    const seen: string[] = [];
    store.run({ label: "outer" }, () => {
      stored(
        "**/*.ts",
        any({
          withFileTypes: true,
          exclude: (entry: any) => {
            seen.push(`${entry.name}:${label()}`);
            return false;
          },
        }),
        (err: any, list: any) => {
          console.log("stored store", label(), seen.join(" "), err, rows(list));
          next();
        },
      );
    });
  },
  () => {
    store.run({ label: "outer" }, () => {
      glob(
        "**/*.ts",
        any({
          withFileTypes: true,
          exclude: () => {
            store.enterWith({ label: "inner" });
            return false;
          },
        }),
        () => {
          console.log("enterWith", label());
          next();
        },
      );
    });
  },
  () => {
    process.chdir(root);
    let moved = false;
    glob(
      ["a/*.txt", "b/*.txt"],
      any({
        withFileTypes: true,
        exclude: (entry: any) => {
          if (!moved && entry.name === "a") {
            moved = true;
            process.chdir(other);
          }
          return false;
        },
      }),
      (err: any, list: any) => {
        process.chdir(root);
        console.log("exclude chdir", err, rows(list));
        next();
      },
    );
  },
  () => {
    const seen: string[] = [];
    glob(
      "**/*.ts",
      any({
        cwd: "d",
        withFileTypes: true,
        exclude: (entry: any) => {
          seen.push(`${entry.name}:${entry.isDirectory()}:${mask(entry.parentPath)}`);
          return entry.name === "sub";
        },
      }),
      (err: any, list: any) => {
        console.log("cwd option exclude", err, rows(list), seen.join(" "));
        next();
      },
    );
  },
  () => {
    const gone = join(parent, "gone");
    mkdirSync(gone);
    process.chdir(gone);
    let removed = false;
    try {
      rmdirSync(gone);
      removed = true;
    } catch {}
    if (!removed) {
      process.chdir(parent);
      next();
      return;
    }
    const attempt = (name: string, run: () => unknown): void => {
      try {
        console.log(name, JSON.stringify(run()));
      } catch (error) {
        console.log(name, JSON.stringify(code(error)));
      }
    };
    attempt("deleted sync", () => globSync("*"));
    attempt("deleted empty exclude", () => globSync("null", any({ cwd: "/dev", exclude: [] })));
    attempt("deleted function exclude", () => globSync("null", any({ cwd: "/dev", exclude: () => false })));
    glob("*.x", (err: any, list: any) => {
      console.log("deleted callback", JSON.stringify(code(err)), list);
      glob("*", any({ cwd: "/dev" }), (cwdErr: any, absolute: any) => {
        glob("/dev/null", any({ cwd: "/dev" }), (patternErr: any, pattern: any) => {
          glob("null", any({ cwd: "/dev", exclude: [] }), (emptyErr: any, empty: any) => {
            process.chdir(parent);
            console.log("deleted absolute", JSON.stringify(code(cwdErr)), absolute, JSON.stringify(code(patternErr)), pattern);
            console.log("deleted callback empty exclude", JSON.stringify(code(emptyErr)), empty);
            next();
          });
        });
      });
    });
  },
  () => {
    rmSync(parent, { recursive: true, force: true });
    console.log("done");
  },
);

next();
