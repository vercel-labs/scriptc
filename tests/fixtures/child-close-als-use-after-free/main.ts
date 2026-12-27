// A child spawned and listened to inside an AsyncLocalStorage run, then left
// with no application reference: the close event must release the captured
// snapshot without reading or releasing the child after its last reference
// went. Run sanitized, this aborts if the close wrapper touches the freed
// child or releases the snapshot twice.
import { fork } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { fileURLToPath } from "node:url";

interface Store {
  tag: string;
}

const als = new AsyncLocalStorage<Store>();
const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
const worker = fileURLToPath(new URL(`./worker.${extension}`, import.meta.url));

als.run({ tag: "close" }, () => {
  const child = fork(worker, [], { execArgv: [] });
  child.on("close", (code) => console.log("close", code));
  // Returning drops the application's reference: the runtime registry is
  // the child's only remaining owner until close fires.
});

setTimeout(() => console.log("done"), 200);
