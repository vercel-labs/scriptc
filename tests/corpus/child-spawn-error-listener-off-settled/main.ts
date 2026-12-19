// A listener registered while the child is settling is retained on it, and
// it captures the child: off() must take it back at any time. A closed
// channel send reports its asynchronous 'error' to the listeners present
// when it is emitted, so a removed listener must not receive it.
//
// The emit itself hands out a snapshot: a listener that removes a sibling
// from inside the emission does not silence it for that emission, and one
// that removes itself stays alive through its own call.
import { spawn } from "node:child_process";

const missing = spawn("/nonexistent/scriptc-child", [], { stdio: "ignore" });
const second = () => {
  console.log("second");
};
const self = () => {
  console.log("self");
  missing.off("error", self);
};
missing.on("error", () => {
  console.log("first");
  missing.off("error", second);
});
missing.on("error", second);
missing.on("error", self);
missing.on("error", () => {
  const child = spawn("node", ["-e", ""], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  child.on("error", (error: NodeJS.ErrnoException) => console.log("channel", error.code));
  child.on("exit", () => {
    const late = () => {
      console.log("late fired");
    };
    child.on("error", late);
    child.off("error", late);
    // Each pair leaves nothing behind: an off that refused would keep the
    // closure and the listener, and the channel's error would reach all of
    // them.
    for (let i = 0; i < 5000; i++) {
      child.on("error", late);
      child.off("error", late);
    }
    console.log("send", child.send({ late: 1 }));
  });
});
