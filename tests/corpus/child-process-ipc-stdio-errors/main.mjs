import { execFileSync, fork, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./worker.mjs", import.meta.url));
const node = process.execPath;
const lines = [];

/**
 * @template {string} T
 * @param {T} value
 * @returns {T}
 */
const entry = (value) => {
  console.log("entry", value);
  return value;
};
const step = (label, value) => {
  console.log("order", label);
  return value;
};
const show = (label, fn) => {
  try {
    fn();
    console.log(label, "returned");
  } catch (error) {
    console.log(label, error.constructor.name, error.code, JSON.stringify(error.message));
  }
};

show("spawnSync ipc", () =>
  spawnSync(node, ["-e", ""], { stdio: [entry("pipe"), entry("pipe"), entry("ipc")] }),
);
show("execFileSync ipc", () =>
  execFileSync(node, ["-e", ""], { stdio: [entry("ignore"), entry("pipe"), entry("ipc")] }),
);
show("spawnSync stdio then timeout", () =>
  spawnSync(node, ["-e", ""], {
    stdio: [entry("pipe"), entry("pipe"), entry("ipc")],
    timeout: step("timeout", 0),
  }),
);
show("spawnSync env then stdio", () =>
  spawnSync(node, ["-e", ""], {
    env: step("env", { A: "1" }),
    stdio: [entry("pipe"), entry("pipe"), entry("ipc")],
  }),
);
show("execFileSync stdio then env", () =>
  execFileSync(node, ["-e", ""], {
    stdio: [entry("ignore"), entry("pipe"), entry("ipc")],
    env: step("env", { A: "1" }),
  }),
);
const conditional = "x".length > 5;
show("execFileSync literal ipc spread env", () =>
  execFileSync(node, ["-v"], {
    stdio: ["ipc"],
    ...(conditional ? { env: { A: "1" } } : {}),
  }),
);
show("spawn two ipc", () =>
  spawn(node, ["-e", ""], { stdio: [entry("ipc"), entry("ipc"), entry("pipe")] }),
);
show("spawn bad entry", () =>
  spawn(node, ["-e", ""], { stdio: [entry("pipe"), entry("bogus"), entry("pipe")] }),
);
show("spawn stdio then timeout", () =>
  spawn(node, ["-e", ""], {
    stdio: [entry("ipc"), entry("ipc"), entry("pipe")],
    timeout: step("timeout", 0),
  }),
);
show("fork cwd then stdio", () =>
  fork(worker, [], { cwd: step("cwd", process.cwd()), stdio: [entry("ignore")] }),
);
show("spawn overlapped two ipc", () =>
  spawn(node, ["-e", ""], { stdio: [entry("overlapped"), entry("ipc"), entry("ipc")] }),
);
const long = /** @type {"bogus"} */ ("x".repeat(10001));
show("spawn long entry", () => spawn(node, ["-e", ""], { stdio: ["pipe", long, "pipe"] }));
const multiline = /** @type {"bogus"} */ ("a\nb");
show("spawn multiline entry", () =>
  spawn(node, ["-e", ""], { stdio: ["pipe", multiline, "pipe"] }),
);
show("fork missing ipc", () => fork(worker, [], { stdio: [entry("ignore"), entry("pipe")] }));
show("fork missing ipc nul env", () =>
  fork(worker, [], { env: { POISON: "a\u0000b" }, stdio: [entry("ignore"), entry("pipe")] }),
);
show("fork two ipc nul env", () =>
  fork(worker, [], {
    env: { POISON: "a\u0000b" },
    stdio: [entry("pipe"), entry("pipe"), entry("pipe"), entry("ipc"), entry("ipc")],
  }),
);
/**
 * @param {{ FLAG: string }} object
 * @returns {"bogus"}
 */
const poison = (object) => {
  console.log("order poison");
  object.FLAG = "a\u0000b";
  return "bogus";
};
const env = { FLAG: "ok" };
show("fork void env", () =>
  fork(worker, [], { env: void step("effect", 1), stdio: [entry("ipc"), entry("ipc")] }),
);
show("fork env read after entries", () =>
  fork(worker, [], { env, stdio: [poison(env), "ipc"] }),
);
/** @returns {string[]} */
const execArgv = () => {
  console.log("step execArgv");
  return [];
};
/** @returns {"json"} */
const serialization = () => {
  console.log("step serialization");
  return "json";
};
/** @returns {string[]} */
const execArgv2 = () => {
  console.log("step execArgv2");
  return [];
};
/** @returns {"json"} */
const serialization2 = () => {
  console.log("step serialization2");
  return "json";
};
show("fork effects before stdio", () =>
  fork(worker, [], {
    execArgv: execArgv(),
    serialization: serialization(),
    stdio: ["ignore", "pipe"],
  }),
);
show("fork effects after stdio", () =>
  fork(worker, [], {
    stdio: ["ignore", "pipe"],
    execArgv: execArgv2(),
    serialization: serialization2(),
  }),
);
show("fork two ipc", () =>
  fork(worker, [], {
    stdio: [entry("pipe"), entry("pipe"), entry("pipe"), entry("ipc"), entry("ipc")],
  }),
);

const first = fork(worker, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
first.on("disconnect", () => lines.push(`first disconnect connected ${first.connected}`));
first.on("exit", (code) => {
  lines.push(`first exit ${code}`);
  const second = fork(worker, [], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  second.on("error", (error) =>
    lines.push(`second error ${error.code} ${JSON.stringify(error.message)}`),
  );
  second.on("message", (message) => {
    if (message.act !== "ready") return;
    second.disconnect();
    lines.push(`second after first connected ${second.connected}`);
    second.disconnect();
    lines.push(`second after second connected ${second.connected}`);
  });
  second.on("exit", (exitCode) => {
    lines.push(`second exit ${exitCode}`);
    for (const line of lines) console.log(line);
  });
  second.send({ act: "wait" });
});
first.send({ act: "child-double" });
