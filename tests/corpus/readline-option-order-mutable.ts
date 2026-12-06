// createInterface reads each numeric option where it appears in the options
// object. A plain read of a mutable binding therefore keeps the value the
// binding held at that position, whether it comes before or after an
// effectful initializer, and Node evaluates the members in source order.
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

function readBeforePrompt(): void {
  let tabSize = 5;
  let historySize = 4;
  let escapeCodeTimeout = 300;
  let crlfDelay = 150;
  function bump(): string {
    tabSize = 9;
    historySize = 12;
    escapeCodeTimeout = 301;
    crlfDelay = 151;
    return "before? ";
  }
  const rl = createInterface({
    input: new PassThrough(),
    terminal: false,
    tabSize,
    historySize,
    escapeCodeTimeout,
    crlfDelay,
    prompt: bump(),
  });
  console.log("before", rl.tabSize, rl.historySize, rl.escapeCodeTimeout, rl.crlfDelay);
  rl.close();
}

function readAfterPrompt(): void {
  let tabSize = 5;
  let historySize = 4;
  let escapeCodeTimeout = 300;
  let crlfDelay = 150;
  function bump(): string {
    tabSize = 9;
    historySize = 12;
    escapeCodeTimeout = 301;
    crlfDelay = 151;
    return "after? ";
  }
  const rl = createInterface({
    input: new PassThrough(),
    terminal: false,
    prompt: bump(),
    tabSize,
    historySize,
    escapeCodeTimeout,
    crlfDelay,
  });
  console.log("after", rl.tabSize, rl.historySize, rl.escapeCodeTimeout, rl.crlfDelay);
  rl.close();
}

readBeforePrompt();
readAfterPrompt();
