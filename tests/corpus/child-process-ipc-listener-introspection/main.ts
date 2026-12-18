// process.listeners('message') answers wrappers that go through the typed
// message adapter real dispatch uses: re-dispatching a malformed message
// must raise the adapter's checked conversion error, not run the compiled
// body with an unconverted dynamic value. Removing every listener also
// unrefs the channel so the child exits, as in Node.
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const child = fork(
  fileURLToPath(new URL(`./child.${extension}`, import.meta.url)),
  [],
  { stdio: ["ignore", "inherit", "inherit", "ipc"] },
);
const timer = setTimeout(() => {
  console.log("timeout");
  child.kill();
}, 3000);
child.on("exit", (code) => {
  clearTimeout(timer);
  console.log("exited", code);
});
