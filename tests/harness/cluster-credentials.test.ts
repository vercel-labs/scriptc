/* A cluster worker's uid and gid are dropped before its exec, so a
 * credentialed setupPrimary starts a worker and a settings value Node's spawn
 * refuses is rejected with Node's error. The programs below print the launch's
 * outcome, or the value the setupPrimary merge kept for the merge cases. */
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const cacheDir = join(
  repoRoot,
  "node_modules/.cache/scriptc-tests/cluster-credentials",
  sanitize ? "san" : "plain",
);

/* Node's setupPrimary merge is an object spread: it reads the options'
 * own enumerable properties through ordinary property access, so an own
 * accessor runs its getter and the merged settings hold the value it
 * answers. A Proxy answers through its ownKeys and get traps, and an
 * inherited accessor is not an own property. */
const forkProgram = (settings: string) => `import * as cluster from "node:cluster";

if (cluster.isPrimary) {
  const settings: any = ${settings};
  cluster.setupPrimary(settings);
  try {
    cluster.fork();
    console.log("forked");
  } catch (error) {
    console.log("rejected", (error as { code?: string }).code);
  }
} else {
  process.exit(0);
}
`;

const mergeProgram = (settings: string) => `import * as cluster from "node:cluster";

const settings: any = ${settings};
cluster.setupPrimary(settings);
console.log("merged", cluster.settings.uid);
`;

async function buildSource(name: string, source: string): Promise<string> {
  const outDir = join(cacheDir, name);
  mkdirSync(outDir, { recursive: true });
  const sourcePath = join(outDir, "main.ts");
  writeFileSync(sourcePath, source);
  const result = await compile(sourcePath, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    sanitize,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return result.binaryPath;
}

async function runSource(name: string, source: string): Promise<string> {
  const run = await execFileAsync(await buildSource(name, source), [], { timeout: 30_000 });
  return run.stdout.trim();
}

/* The binary under a shell that sets SIGCHLD to SIG_IGN before exec, which the
 * exec keeps: the launch has to restore the default action to reap its worker. */
async function runIgnoringSigchld(name: string, source: string): Promise<string> {
  const binaryPath = await buildSource(name, source);
  const run = await execFileAsync("/bin/sh", ["-c", `trap "" CHLD; exec "$0"`, binaryPath], {
    timeout: 30_000,
  });
  return run.stdout.trim();
}

test.skipIf(process.platform === "win32")(
  "a credentialed cluster launch starts the worker",
  async () => {
    expect(
      await runSource(
        "forked",
        forkProgram("{ uid: process.getuid?.(), gid: process.getgid?.() }"),
      ),
    ).toBe("forked");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a credentialed worker is reaped when the primary inherited SIGCHLD ignored",
  async () => {
    const source = `import * as cluster from "node:cluster";

if (cluster.isPrimary) {
  cluster.setupPrimary({ uid: process.getuid?.(), gid: process.getgid?.() });
  const worker = cluster.fork();
  worker.on("exit", (code) => console.log("worker exit", code));
} else {
  process.exit(0);
}
`;
    expect(await runIgnoringSigchld("sigchld-ignored", source)).toBe("worker exit 0");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a credentialed worker does not inherit the primary's open descriptors",
  async () => {
    const source = `import * as fs from "node:fs";
import * as cluster from "node:cluster";

if (cluster.isPrimary) {
  const fd = fs.openSync("/dev/null", "r");
  cluster.setupPrimary({ uid: process.getuid?.(), gid: process.getgid?.() });
  const env: any = {};
  env.PROBE_FD = String(fd);
  const worker = cluster.fork(env);
  worker.on("exit", (code) => console.log("worker exit", code));
} else {
  try {
    fs.fstatSync(Number(process.env.PROBE_FD));
    console.log("reachable");
  } catch (error) {
    console.log("closed", (error as { code?: string }).code);
  }
  process.exit(0);
}
`;
    expect(await runSource("open-descriptor", source)).toBe("closed EBADF\nworker exit 0");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a uid supplied by a getter is read by the merge and rejected",
  async () => {
    expect(await runSource("getter-uid", forkProgram("{ get uid() { return -1; } }"))).toBe(
      "rejected EINVAL",
    );
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a uid supplied by an own accessor property is read by the merge and rejected",
  async () => {
    const source = forkProgram(`(() => {
  const options: any = {};
  Object.defineProperty(options, "uid", {
    get() {
      return -1;
    },
    enumerable: true,
    configurable: true,
  });
  return options;
})()`);
    expect(await runSource("own-accessor-uid", source)).toBe("rejected EINVAL");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a uid supplied through a Proxy trap is read by the merge and rejected",
  async () => {
    const source = forkProgram(`(() => {
  const target: any = {};
  Object.defineProperty(target, "uid", {
    get() {
      return -1;
    },
    enumerable: true,
    configurable: true,
  });
  return new Proxy(target, {
    get(t: any, key: any) {
      return t[key];
    },
  });
})()`);
    expect(await runSource("proxy-uid", source)).toBe("rejected EINVAL");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a uid supplied by a getter on a function settings value is rejected",
  async () => {
    const source = forkProgram(`(() => {
  function settings() {}
  Object.defineProperty(settings, "uid", {
    get() {
      return -1;
    },
    enumerable: true,
    configurable: true,
  });
  return settings;
})()`);
    expect(await runSource("function-uid", source)).toBe("rejected EINVAL");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a uid supplied by a getter on an array settings value is rejected",
  async () => {
    const source = forkProgram(`(() => {
  const settings: any[] = [];
  Object.defineProperty(settings, "uid", {
    get() {
      return -1;
    },
    enumerable: true,
    configurable: true,
  });
  return settings;
})()`);
    expect(await runSource("array-uid", source)).toBe("rejected EINVAL");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "an inherited accessor is not an own property of the merged settings",
  async () => {
    const source = mergeProgram(`(() => {
  const proto: any = {};
  Object.defineProperty(proto, "uid", {
    get() {
      return 0;
    },
    enumerable: true,
    configurable: true,
  });
  return Object.create(proto);
})()`);
    expect(await runSource("inherited-uid", source)).toBe("merged undefined");
  },
  120_000,
);

test.skipIf(process.platform === "win32")(
  "a class prototype accessor is not an own property of the merged settings",
  async () => {
    const source = mergeProgram(`new (class Settings {
  get uid(): number {
    return 0;
  }
})()`);
    expect(await runSource("class-uid", source)).toBe("merged undefined");
  },
  120_000,
);
