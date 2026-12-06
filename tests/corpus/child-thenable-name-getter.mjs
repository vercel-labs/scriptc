// A ChildProcess thenable is adopted by calling its own `then` with the
// child as `this`; Node reads neither name nor length there, so a throwing
// name accessor does not disturb the adoption.
import { spawn } from "node:child_process";

const child = spawn("true");
const then = function (resolve) {
  console.log("then called", this === child);
  resolve("ok");
};
Object.defineProperty(then, "name", {
  configurable: true,
  get() {
    throw new Error("name boom");
  },
});
child.then = then;

async function adopt(value) {
  const settled = await value;
  console.log("await-value", String(settled));
}

adopt(child).then(
  () => console.log("adopted"),
  (error) => console.log("rejected-message", String(error && error.message)),
);
setTimeout(() => console.log("end"), 200);
