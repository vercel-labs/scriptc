// createInterface holds each option value at the position it appears, so a
// control-flow narrowing of a mutable record field is read before a later
// prompt initializer can rewrite or clear the field.
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

type Shared = { tab?: number; history?: number };

function rewritten(): void {
  const shared: Shared = { tab: 7, history: 3 };
  function rewrite(): string {
    shared.tab = 9;
    shared.history = 12;
    return "rewritten? ";
  }
  if (shared.tab !== undefined && shared.history !== undefined) {
    const rl = createInterface({
      input: new PassThrough(),
      terminal: false,
      tabSize: shared.tab,
      historySize: shared.history,
      prompt: rewrite(),
    });
    console.log("rewrite", rl.tabSize, rl.historySize);
    rl.close();
  }
}

function cleared(): void {
  const shared: Shared = { tab: 7, history: 3 };
  function clear(): string {
    delete shared.tab;
    delete shared.history;
    return "cleared? ";
  }
  if (shared.tab !== undefined && shared.history !== undefined) {
    const rl = createInterface({
      input: new PassThrough(),
      terminal: false,
      tabSize: shared.tab,
      historySize: shared.history,
      prompt: clear(),
    });
    console.log("delete", rl.tabSize, rl.historySize);
    rl.close();
  }
}

rewritten();
cleared();
