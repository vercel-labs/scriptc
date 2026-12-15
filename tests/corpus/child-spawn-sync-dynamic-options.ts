import { spawnSync } from "node:child_process";

interface Report {
  status: number | null;
  stdout: unknown;
}

function report(label: string, run: () => Report): void {
  try {
    const result = run();
    const out = typeof result.stdout === "string" ? result.stdout : "<bytes>";
    console.log(label, String(result.status), JSON.stringify(out));
  } catch (error) {
    const e = error as { code?: string; message?: string };
    console.log(label, "threw", e.code, JSON.stringify(e.message));
  }
}

const encodingOptions = { encoding: "utf8" as const };
report("bound options", () => spawnSync("/bin/sh", ["-c", "printf out"], encodingOptions));

const throughUnknown: unknown = { encoding: "utf8", timeout: 5000 };
report("through unknown", () =>
  spawnSync("/bin/sh", ["-c", "printf hi"], throughUnknown as { encoding: "utf8" }));

const inputOptions: unknown = { stdio: "pipe", input: "in", encoding: "utf8" };
report("input", () => spawnSync("/bin/sh", ["-c", "cat"], inputOptions as { encoding: "utf8" }));

const environment: unknown = { env: { DYNAMIC_PROBE: "value" }, encoding: "utf8" };
report("env", () =>
  spawnSync("/bin/sh", ["-c", 'printf %s "$DYNAMIC_PROBE"'], environment as { encoding: "utf8" }));

const captured: unknown = { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" };
report("captured", () => spawnSync("/bin/sh", ["-c", "printf cap"], captured as { encoding: "utf8" }));

const slots: string[] = ["ignore", "pipe", "pipe"];
const variableStdio: unknown = { stdio: slots, encoding: "utf8" };
report("stdio from a variable", () =>
  spawnSync("/bin/sh", ["-c", "printf slots"], variableStdio as { encoding: "utf8" }));

const variableEnv: Record<string, string> = { DYNAMIC_ENV: "variable" };
const envFromVariable: unknown = { env: variableEnv, encoding: "utf8" };
report("env from a variable", () =>
  spawnSync("/bin/sh", ["-c", 'printf %s "$DYNAMIC_ENV"'], envFromVariable as { encoding: "utf8" }));

const shellOptions: unknown = { shell: true, encoding: "utf8" };
report("shell", () => spawnSync("printf shell", [], shellOptions as { encoding: "utf8" }));

const signalOptions: unknown = { killSignal: 9, encoding: "utf8" };
report("signal", () => spawnSync("/bin/sh", ["-c", "printf sig"], signalOptions as { encoding: "utf8" }));

const rangeOptions: unknown = { timeout: -1 };
report("timeout range", () => spawnSync("/bin/sh", [], rangeOptions as { timeout: number }));

const nanOptions: unknown = { timeout: NaN };
report("timeout NaN", () => spawnSync("/bin/sh", [], nanOptions as { timeout: number }));

const bogusStdio: any = { stdio: "bogus" };
report("stdio string", () => spawnSync("/bin/sh", [], bogusStdio));

const stringTimeout: any = { timeout: "5" };
report("timeout string", () => spawnSync("/bin/sh", [], stringTimeout));

const numberStdio: any = { stdio: 1 };
report("stdio number", () => spawnSync("/bin/sh", [], numberStdio));

const falseStdio: any = { stdio: false, encoding: "utf8" };
report("stdio false", () => spawnSync("/bin/sh", ["-c", "printf falsy"], falseStdio));

const zeroStdio: any = { stdio: 0, encoding: "utf8" };
report("stdio zero", () => spawnSync("/bin/sh", ["-c", "printf falsy"], zeroStdio));

const emptyStdio: any = { stdio: "", encoding: "utf8" };
report("stdio empty string", () => spawnSync("/bin/sh", ["-c", "printf falsy"], emptyStdio));

const nullStdio: any = { stdio: null, encoding: "utf8" };
report("stdio null", () => spawnSync("/bin/sh", ["-c", "printf falsy"], nullStdio));

const undefinedStdio: any = { stdio: undefined, encoding: "utf8" };
report("stdio undefined", () => spawnSync("/bin/sh", ["-c", "printf falsy"], undefinedStdio));

const nanStdio: any = { stdio: NaN, encoding: "utf8" };
report("stdio NaN", () => spawnSync("/bin/sh", ["-c", "printf falsy"], nanStdio));

const negativeStdio: any = { stdio: -1 };
report("stdio negative", () => spawnSync("/bin/sh", ["-c", "printf negative"], negativeStdio));

let fdReads = 0;
const fdEntry: any = {
  get fd() {
    fdReads += 1;
    if (fdReads === 1) return 1;
    throw new Error("second fd read");
  },
};
const fdTwiceStdio: any = { stdio: ["ignore", "pipe", "pipe", fdEntry] };
report("stdio fd read twice", () => spawnSync("/bin/sh", ["-c", "printf fd"], fdTwiceStdio));
console.log("fd getter reads", fdReads);

const extraStdioIpc: any = { stdio: ["ignore", "pipe", "pipe", "ipc"] };
report("stdio extra ipc", () => spawnSync("/bin/sh", ["-c", "printf extra"], extraStdioIpc));

const ipcStdioSlot: any = { stdio: ["ipc", "pipe", "pipe"] };
report("stdio ipc slot", () => spawnSync("/bin/sh", ["-c", "printf extra"], ipcStdioSlot));

const extraStdioBoolean: any = { stdio: ["ignore", "pipe", "pipe", true] };
report("stdio extra boolean", () =>
  spawnSync("/bin/sh", ["-c", "printf extra"], extraStdioBoolean));

const extraThenIpc: any = { stdio: ["pipe", "pipe", "pipe", "ignore", "ipc"] };
report("stdio extra then ipc", () => spawnSync("/bin/sh", ["-c", "printf extra"], extraThenIpc));

const extraThenBoolean: any = { stdio: ["pipe", "pipe", "pipe", "ignore", true] };
report("stdio extra then boolean", () =>
  spawnSync("/bin/sh", ["-c", "printf extra"], extraThenBoolean));

const bareObjectStdio: any = { stdio: ["pipe", {}, "pipe"] };
report("stdio bare object", () => spawnSync("/bin/sh", ["-c", "printf extra"], bareObjectStdio));

const bareArrayStdio: any = { stdio: ["pipe", [], "pipe"] };
report("stdio bare array", () => spawnSync("/bin/sh", ["-c", "printf extra"], bareArrayStdio));

const extraStdioBadInput: any = { stdio: ["ignore", "pipe", "pipe", 7], input: 5 };
report("stdio extra bad input", () =>
  spawnSync("/bin/sh", ["-c", "printf extra"], extraStdioBadInput));

const extraStdioBadInputEncoding: any = {
  stdio: ["ignore", "pipe", "pipe", 7],
  input: "x",
  encoding: "bogus",
};
report("stdio extra unknown input encoding", () =>
  spawnSync("/bin/sh", ["-c", "printf extra"], extraStdioBadInputEncoding));

const detachedBadStdio: any = { detached: true, stdio: "bogus" };
report("detached bad stdio", () => spawnSync("/bin/sh", ["-c", "printf extra"], detachedBadStdio));

const maxBufferBadInput: any = { maxBuffer: 16, input: 5 };
report("maxBuffer bad input", () => spawnSync("/bin/sh", ["-c", "printf extra"], maxBufferBadInput));

const maxBufferNegative: any = { maxBuffer: -1 };
report("maxBuffer range", () => spawnSync("/bin/sh", ["-c", "printf out"], maxBufferNegative));

const maxBufferString: any = { maxBuffer: "16" };
report("maxBuffer type", () => spawnSync("/bin/sh", ["-c", "printf out"], maxBufferString));

const maxBufferNaN: any = { maxBuffer: NaN };
report("maxBuffer NaN", () => spawnSync("/bin/sh", ["-c", "printf out"], maxBufferNaN));

const maxBufferBeforeStdio: any = { maxBuffer: -1, stdio: "bogus" };
report("maxBuffer before stdio", () =>
  spawnSync("/bin/sh", ["-c", "printf out"], maxBufferBeforeStdio));

const ignoredStdinBufferEncoding: any = { stdio: "ignore", input: "x", encoding: "buffer" };
report("ignored stdin buffer encoding", () =>
  spawnSync("/bin/sh", ["-c", "printf ignored"], ignoredStdinBufferEncoding));

const ignoredStdinUnknownEncoding: any = { stdio: "ignore", input: "x", encoding: "nope-enc" };
report("ignored stdin unknown encoding", () =>
  spawnSync("/bin/sh", ["-c", "printf ignored"], ignoredStdinUnknownEncoding));

const ignoredStdinEncoding: any = {
  stdio: ["ignore", "pipe", "pipe"],
  input: "x",
  encoding: "utf8",
};
report("ignored stdin encoding", () =>
  spawnSync("/bin/sh", ["-c", "printf kept"], ignoredStdinEncoding));

const numberEncoding: any = { encoding: 5 };
report("encoding number", () => spawnSync("/bin/sh", [], numberEncoding));

const bogusEncoding: any = { encoding: "bogus" };
report("encoding", () => spawnSync("/bin/sh", ["-c", "printf out"], bogusEncoding));

const emptyEncoding: any = { encoding: "bogus" };
report("encoding without output", () => spawnSync("/bin/sh", ["-c", "true"], emptyEncoding));

const badSignal: any = { killSignal: "NOPE" };
report("signal name", () => spawnSync("/bin/sh", [], badSignal));

const badCwd: any = { cwd: 3 };
report("cwd type", () => spawnSync("/bin/sh", [], badCwd));

const badShell: any = { shell: 1 };
report("shell type", () => spawnSync("/bin/sh", [], badShell));

const badInput: any = { input: 3 };
report("input type", () => spawnSync("/bin/sh", [], badInput));

const badDetached: any = { detached: "yes" };
report("detached type", () => spawnSync("/bin/sh", [], badDetached));

const badUid: any = { uid: true };
report("uid type", () => spawnSync("/bin/sh", [], badUid));

const badWindowsHide: any = { windowsHide: "no" };
report("windowsHide type", () => spawnSync("/bin/sh", [], badWindowsHide));

report("null options", () => spawnSync("/bin/sh", [], null as unknown as { encoding: "utf8" }));
report("array options", () => spawnSync("/bin/sh", [], [] as unknown as { encoding: "utf8" }));
report("string options", () => spawnSync("/bin/sh", [], "x" as unknown as { encoding: "utf8" }));

let hiddenReads = 0;
const hiddenGetter: any = { encoding: "utf8" };
Object.defineProperty(hiddenGetter, "cwd", {
  get() {
    hiddenReads += 1;
    return "/";
  },
  enumerable: false,
  configurable: true,
});
report("non-enumerable getter", () => spawnSync("/bin/sh", ["-c", "printf kept"], hiddenGetter));
console.log("non-enumerable getter reads", hiddenReads);

let visibleReads = 0;
const visibleGetter: any = { encoding: "utf8" };
Object.defineProperty(visibleGetter, "cwd", {
  get() {
    visibleReads += 1;
    return "/";
  },
  enumerable: true,
  configurable: true,
});
report("enumerable getter", () => spawnSync("/bin/sh", ["-c", "printf shown"], visibleGetter));
console.log("enumerable getter reads", visibleReads);

const mutatedArgs = ["-c", "printf first"];
const mutatingGetter: any = { encoding: "utf8" };
Object.defineProperty(mutatingGetter, "cwd", {
  get() {
    mutatedArgs[1] = "printf second";
    return "/";
  },
  enumerable: true,
  configurable: true,
});
report("args snapshot", () => spawnSync("/bin/sh", mutatedArgs, mutatingGetter));
console.log("args after", JSON.stringify(mutatedArgs));

const bufferOptions = { encoding: "buffer" as const };
const bufferedRun = spawnSync("/bin/sh", ["-c", "printf raw"], bufferOptions);
console.log("encoding buffer", String(bufferedRun.status), bufferedRun.stdout.length, String(bufferedRun.stdout));

const bufferInputOptions = { encoding: "buffer" as const, input: "in" };
report("encoding buffer input", () => spawnSync("/bin/sh", ["-c", "cat"], bufferInputOptions));

const silentBufferOptions = { encoding: "buffer" as const };
const silentBufferRun = spawnSync("/bin/sh", ["-c", "true"], silentBufferOptions);
console.log("encoding buffer without output", String(silentBufferRun.status), silentBufferRun.stdout.length);

const proxyLog: string[] = [];
const proxyTarget: any = { encoding: "utf8" };
const optionsProxy = new Proxy(proxyTarget, {
  getOwnPropertyDescriptor(target: any, key: string) {
    proxyLog.push("descriptor:" + key);
    return Object.getOwnPropertyDescriptor(target, key);
  },
  get(target: any, key: string) {
    proxyLog.push("get:" + key);
    return target[key];
  },
});
report("proxy options", () => spawnSync("/bin/sh", ["-c", "printf proxied"], optionsProxy as any));
console.log("proxy traps", proxyLog.join(" "));
