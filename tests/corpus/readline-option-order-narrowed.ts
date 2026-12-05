// createInterface reads each option initializer where it appears in the
// options object. A numeric option taken from a record narrowed to one arm
// keeps the value the field held at that position: Node evaluates the
// object literal's members in source order, so a later prompt initializer
// that rewrites the field cannot change what the earlier option read.
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

type TabOptions = { kind: "tab"; tabSize: number } | { kind: "plain"; width: number };
type HistoryOptions =
  | { kind: "history"; historySize: number }
  | { kind: "plain"; width: number };

function readTabSize(): void {
  const options: TabOptions = { kind: "tab", tabSize: 7 };
  function rewriteTabSize(): string {
    (options as { kind: "tab"; tabSize: number }).tabSize = 9;
    return "tab? ";
  }
  if (options.kind === "tab") {
    const rl = createInterface({
      input: new PassThrough(),
      terminal: false,
      tabSize: options.tabSize,
      prompt: rewriteTabSize(),
    });
    console.log("tabSize", rl.tabSize);
    rl.close();
  }
}

function readHistorySize(): void {
  const options: HistoryOptions = { kind: "history", historySize: 3 };
  function rewriteHistorySize(): string {
    (options as { kind: "history"; historySize: number }).historySize = 12;
    return "history? ";
  }
  if (options.kind === "history") {
    const rl = createInterface({
      input: new PassThrough(),
      terminal: false,
      historySize: options.historySize,
      prompt: rewriteHistorySize(),
    });
    console.log("historySize", rl.historySize);
    rl.close();
  }
}

readTabSize();
readHistorySize();
