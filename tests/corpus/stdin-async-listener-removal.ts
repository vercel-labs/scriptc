// Removing an async (or otherwise returning) stdin listener by off() takes
// the listener's own function value, not the void thunk the compiler wraps
// it in. The program re-runs itself with a pipe so the parent controls the
// write boundaries and the first chunk lands before the removal.
import { spawn } from "node:child_process";

if (process.argv[2] === "child") {
  process.stdin.setEncoding("utf8");
  let removed = "";
  let all = "";
  const onData = async (chunk: string): Promise<void> => {
    removed += chunk;
    process.stdin.off("data", onData);
  };
  process.stdin.on("data", onData);
  process.stdin.on("data", (chunk: string) => {
    all += chunk;
  });
  process.stdin.on("end", () => {
    console.log(JSON.stringify({ removed, all }));
  });
  console.log("ready");
} else {
  const child = spawn(process.execPath, [process.argv[1]!, "child"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  let out = "";
  let started = false;
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    out += chunk;
    if (started || !out.includes("ready\n")) return;
    started = true;
    child.stdin!.write("abc");
    setTimeout(() => {
      child.stdin!.write("def");
      child.stdin!.end();
    }, 100);
  });
  child.on("close", (code: number | null) => {
    process.stdout.write(out);
    console.log("child exit", code);
  });
}
