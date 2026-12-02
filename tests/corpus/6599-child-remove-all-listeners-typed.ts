// The TYPED ChildProcess surface: a program that names the type compiles
// removeAllListeners/listenerCount exactly as Node's class (extends
// EventEmitter) allows, and the answers are Node's: removal never affects an
// event already being dispatched, removal before it leaves it empty, and the
// counts afterwards are live.
import { spawn } from "node:child_process";

if (process.argv.includes("--child-mode")) process.exit(0);
const spawnChild = () => spawn(process.execPath, ["--child-mode"]);
const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function removalDuringClose(): Promise<void> {
  const child = spawnChild();
  const seen: string[] = [];
  child.on("close", () => {
    seen.push("first");
    child.removeAllListeners("close");
  });
  child.on("close", () => seen.push("second"));
  child.on("close", () => seen.push("count:" + child.listenerCount("close")));
  await new Promise<void>((resolve) => child.on("close", () => resolve()));
  console.log("during", seen.join(","));
}

async function removalInExit(): Promise<void> {
  const child = spawnChild();
  const seen: string[] = [];
  child.on("exit", () => {
    seen.push("exit");
    child.removeAllListeners("close");
  });
  child.on("close", () => seen.push("close"));
  await new Promise<void>((resolve) => child.on("exit", () => resolve()));
  await after(200);
  console.log("before", seen.join(","), "count:" + child.listenerCount("close"));
}

async function noArgumentRemoval(): Promise<void> {
  const child = spawnChild();
  const seen: string[] = [];
  await new Promise<void>((resolve) => {
    child.on("exit", () => {
      seen.push("exit");
      child.removeAllListeners();
      seen.push("counts:" + child.listenerCount("exit") + "," + child.listenerCount("close"));
      resolve();
    });
  });
  await after(200);
  console.log("all", seen.join(","));
}

async function onceDuringClose(): Promise<void> {
  const child = spawnChild();
  const seen: string[] = [];
  child.once("close", () => {
    seen.push("once");
    child.removeAllListeners("close");
  });
  child.on("close", () => seen.push("plain"));
  await new Promise<void>((resolve) => child.on("close", () => resolve()));
  console.log("once", seen.join(","), "count:" + child.listenerCount("close"));
}

async function main(): Promise<void> {
  await removalDuringClose();
  await removalInExit();
  await noArgumentRemoval();
  await onceDuringClose();
  console.log("done");
}
main();
