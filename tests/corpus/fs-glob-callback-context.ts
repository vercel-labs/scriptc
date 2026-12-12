/** Tests fs.glob callback cwd capture, AsyncLocalStorage propagation, and deleted-cwd errors. */
import { AsyncLocalStorage } from "node:async_hooks";
import { glob, globSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const parent = mkdtempSync(join(tmpdir(), "scriptc-glob-context-"));
const root = join(parent, "root");
const other = join(parent, "other");
mkdirSync(join(root, "d/sub"), { recursive: true });
mkdirSync(join(other, "d/sub"), { recursive: true });
for (const file of ["a.ts", "d/b.ts", "d/sub/c.ts"]) writeFileSync(join(root, file), "");
for (const file of ["x.ts", "d/y.ts", "d/sub/z.ts"]) writeFileSync(join(other, file), "");
process.chdir(root);

const any = (value: unknown): any => value;
const mask = (path: string): string =>
  path.startsWith(root)
    ? `<root>${path.slice(root.length)}`
    : path.startsWith(other)
      ? `<other>${path.slice(other.length)}`
      : path;
const describe = (rows: any[]): string => rows.map((row) => `${row.name}:${mask(row.parentPath)}`).join(" ");
const attempt = (label: string, run: () => unknown): void => {
  try {
    console.log(label, "->", JSON.stringify(run()));
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, "threw", e.name, e.code);
  }
};
const inDeletedCwd = (label: string, run: () => void): void => {
  const gone = join(parent, label);
  mkdirSync(gone);
  process.chdir(gone);
  try {
    rmdirSync(gone);
  } catch {
    process.chdir(tmpdir());
    console.log(label, "skipped");
    steps.shift()?.();
    return;
  }
  run();
};

const steps: (() => void)[] = [
  () => {
    glob("*.ts", any({ withFileTypes: true }), (err: any, rows: any) => {
      process.chdir(root);
      console.log("default cwd", err, describe(rows));
      steps.shift()?.();
    });
    process.chdir(other);
  },
  () => {
    glob("*.ts", any({ withFileTypes: true, cwd: "d" }), (err: any, rows: any) => {
      process.chdir(root);
      console.log("relative cwd", err, describe(rows));
      steps.shift()?.();
    });
    process.chdir(other);
  },
  () => {
    glob("d/*.ts", any({ withFileTypes: true }), (err: any, rows: any) => {
      process.chdir(root);
      console.log("subdirectory walk", err, describe(rows));
      steps.shift()?.();
    });
    process.chdir(other);
  },
  () => {
    const store = new AsyncLocalStorage();
    const seen: string[] = [];
    const label = (): string => any(store.getStore())?.label ?? "none";
    store.run({ label: "outer" }, () => {
      glob(
        "**/*.ts",
        any({
          withFileTypes: true,
          exclude: (entry: any) => {
            seen.push(`${entry.name}:${label()}`);
            return false;
          },
        }),
        (err: any, rows: any) => {
          console.log("store", label(), seen.join(" "), err, describe(rows));
          steps.shift()?.();
        },
      );
    });
  },
  () => {
    const store = new AsyncLocalStorage();
    const stored = any(glob);
    const seen: string[] = [];
    const label = (): string => any(store.getStore())?.label ?? "none";
    store.run({ label: "stored" }, () => {
      stored(
        "**/*.ts",
        any({
          withFileTypes: true,
          exclude: (entry: any) => {
            seen.push(`${entry.name}:${label()}`);
            return false;
          },
        }),
        (err: any, rows: any) => {
          console.log("stored", label(), seen.join(" "), err, describe(rows));
          steps.shift()?.();
        },
      );
    });
  },
  () => {
    const store = new AsyncLocalStorage();
    const stored = any(glob);
    const label = (): string => any(store.getStore())?.label ?? "none";
    store.run({ label: "outer" }, () => {
      stored(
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
          steps.shift()?.();
        },
      );
    });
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
      (err: any, rows: any) => {
        console.log("cwd option exclude", err, describe(rows), seen.join(" "));
        steps.shift()?.();
      },
    );
  },
  () => {
    const seen: string[] = [];
    glob(
      ["*.txt", "d/*.ts"],
      any({
        exclude: (p: any) => {
          seen.push(p);
          if (seen.length === 1) process.chdir(other);
          return false;
        },
      }),
      (err: any, files: any) => {
        process.chdir(root);
        console.log("exclude chdir", err, files.join(" "), seen.join(" "));
        steps.shift()?.();
      },
    );
  },
  () =>
    inDeletedCwd("deleted", () => {
      attempt("deleted sync empty", () => globSync([]).length);
      attempt("deleted sync bad pattern", () => globSync(any(5)));
      attempt("deleted callback bad pattern", () => glob(any(5), () => console.log("not reached")));
      glob("*.x", (err: any, files: any) => {
        console.log(
          "deleted callback",
          err ? err.code : null,
          err ? err.syscall : null,
          err ? "path" in err : null,
          err ? err.errno : null,
          err ? err.message : null,
          files,
        );
        glob("*", any({ cwd: "/dev" }), (err2: any, files2: any) => {
          console.log("deleted relative pattern", err2 ? err2.code : null, err2 ? err2.syscall : null, files2);
          glob("/dev/null", any({ cwd: "/dev" }), (err3: any, files3: any) => {
            process.chdir(tmpdir());
            console.log("deleted absolute cwd", err3, files3);
            steps.shift()?.();
          });
        });
      });
    }),
  () =>
    inDeletedCwd("deleted-empty", () => {
      glob(any([]), (err: any, files: any) => {
        process.chdir(tmpdir());
        console.log("deleted callback empty", err, files);
        steps.shift()?.();
      });
    }),
  () => finish(),
];

function finish(): void {
  process.chdir(tmpdir());
  rmSync(parent, { recursive: true, force: true });
  console.log("done");
}

steps.shift()?.();
