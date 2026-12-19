// cluster.fork's uid and gid settings: the worker re-runs the artifact with
// the credentials the primary asked for, a settings value Node's spawn
// refuses is refused here with the same error, and a launch that asks for
// neither keeps the worker's inherited supplementary groups.
const cluster = require("cluster");

const describe = (error) =>
  error.constructor.name + " " + error.code + " " + error.errno + " " + error.syscall + " " + JSON.stringify(error.message);

const refuse = (label, settings) => {
  cluster.setupPrimary(settings);
  try {
    cluster.fork();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, describe(error));
  }
};

const kernelGroups = () => {
  if (process.platform !== "linux") return "not-linux";
  try {
    const status = require("fs").readFileSync("/proc/self/status", "utf8");
    const at = status.indexOf("Groups:");
    if (at < 0) return "no-line";
    return status.slice(at, status.indexOf("\n", at)).trim();
  } catch (error) {
    return "unreadable";
  }
};

const runs = [
  ["both", { uid: process.getuid(), gid: process.getgid() }],
  ["uid-only", { uid: process.getuid(), gid: undefined }],
  ["gid-only", { uid: undefined, gid: process.getgid() }],
  ["nullish", { uid: null, gid: null }],
  ["absent", { uid: undefined, gid: undefined }],
];

if (cluster.isPrimary) {
  const envWithGetter = {};
  Object.defineProperty(envWithGetter, "BOOM", {
    get() {
      throw new Error("env getter");
    },
    enumerable: true,
    configurable: true,
  });
  cluster.setupPrimary({ uid: String(process.getuid()) });
  try {
    cluster.fork(envWithGetter);
    console.log("env-getter no throw");
  } catch (error) {
    console.log("env-getter", error.constructor.name, error.code, JSON.stringify(error.message));
  }

  const envWithValue = { BOOM: {} };
  Object.defineProperty(envWithValue.BOOM, "toString", {
    value() {
      throw new Error("env value");
    },
  });
  cluster.setupPrimary({ uid: String(process.getuid()) });
  try {
    cluster.fork(envWithValue);
    console.log("env-value no throw");
  } catch (error) {
    console.log("env-value", error.constructor.name, error.code, JSON.stringify(error.message));
  }

  refuse("uid-string", { uid: String(process.getuid()) });
  refuse("uid-fraction", { uid: 0.5 });
  refuse("uid-boolean", { uid: true });
  refuse("uid-negative", { uid: -1 });
  refuse("gid-string", { gid: String(process.getgid()) });
  cluster.setupPrimary({ uid: process.getuid(), gid: process.getgid() });
  console.log("settings", cluster.settings.uid === process.getuid(), cluster.settings.gid === process.getgid());

  let next = 0;
  const runCase = () => {
    if (next === runs.length) {
      console.log("done");
      return;
    }
    const entry = runs[next++];
    cluster.setupPrimary(entry[1]);
    const worker = cluster.fork();
    let message = null;
    let exitCode = null;
    const report = () => {
      if (message === null || exitCode === null) return;
      console.log(entry[0], message, "exit", exitCode);
      runCase();
    };
    worker.on("message", (received) => {
      message = JSON.stringify(received);
      worker.disconnect();
      report();
    });
    worker.on("exit", (code) => {
      exitCode = code;
      report();
    });
  };
  runCase();
} else {
  process.send({
    uid: process.getuid(),
    gid: process.getgid(),
    euid: process.geteuid(),
    egid: process.getegid(),
    groups: kernelGroups(),
  });
}
