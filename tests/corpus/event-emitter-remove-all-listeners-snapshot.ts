import { EventEmitter } from "node:events";

const added = new EventEmitter();
const addedLog: string[] = [];
added.on("removeListener", (name: string) => {
  addedLog.push(name);
  if (name === "a") added.on("b", () => {});
});
added.on("a", () => {});
added.removeAllListeners();
console.log(JSON.stringify(addedLog), JSON.stringify(added.eventNames()));

const readded: any = new EventEmitter();
const key = Symbol("same");
const readdedLog: string[] = [];
readded.on("removeListener", (name: any) => {
  readdedLog.push(name === key ? "same symbol" : String(name));
  // Cap reinsertions so a live rescan fails with extra notifications instead of hanging.
  if (name === key && readdedLog.length < 3) readded.on(key, () => {});
});
readded.on(key, () => {});
readded.removeAllListeners();
console.log(JSON.stringify(readdedLog), JSON.stringify(readded.eventNames()));
