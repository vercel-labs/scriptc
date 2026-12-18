// A control-flow narrowing of a shared mutable record field lowers to a
// narrowing over a field read. createInterface holds the value at the
// position its option appears, so a later prompt initializer that rewrites
// or deletes the field cannot change an earlier option read.
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

type TabRecord = { tab?: number };

const rewritten: TabRecord = { tab: 4 };
function rewriteTab(): string {
  rewritten.tab = 8;
  return "rewritten? ";
}

const deleted: TabRecord = { tab: 6 };
function deleteTab(): string {
  delete deleted.tab;
  return "deleted? ";
}

type Settings = { tabSize?: number; historySize?: number; crlfDelay?: number; escapeCodeTimeout?: number };

const settings: Settings = { tabSize: 7, historySize: 3, crlfDelay: 150, escapeCodeTimeout: 300 };
const alias = settings;
function rewriteSettings(): string {
  alias.tabSize = 9;
  alias.historySize = 12;
  alias.crlfDelay = 151;
  alias.escapeCodeTimeout = 301;
  return "settings? ";
}

type Nested = { tab: { size?: number } };
const nested: Nested = { tab: { size: 5 } };
function rewriteNested(): string {
  nested.tab.size = 11;
  return "nested? ";
}

if (rewritten.tab !== undefined) {
  const rl = createInterface({
    input: new PassThrough(),
    terminal: false,
    tabSize: rewritten.tab,
    prompt: rewriteTab(),
  });
  console.log("rewrite", rl.tabSize);
  rl.close();
}

if (deleted.tab !== undefined) {
  const rl = createInterface({
    input: new PassThrough(),
    terminal: false,
    tabSize: deleted.tab,
    prompt: deleteTab(),
  });
  console.log("delete", rl.tabSize);
  rl.close();
}

if (
  alias.tabSize !== undefined &&
  alias.historySize !== undefined &&
  alias.crlfDelay !== undefined &&
  alias.escapeCodeTimeout !== undefined
) {
  const rl = createInterface({
    input: new PassThrough(),
    terminal: false,
    tabSize: alias.tabSize,
    historySize: alias.historySize,
    crlfDelay: alias.crlfDelay,
    escapeCodeTimeout: alias.escapeCodeTimeout,
    prompt: rewriteSettings(),
  });
  console.log("alias", rl.tabSize, rl.historySize, rl.crlfDelay, rl.escapeCodeTimeout);
  rl.close();
}

if (nested.tab.size !== undefined) {
  const rl = createInterface({
    input: new PassThrough(),
    terminal: false,
    tabSize: nested.tab.size,
    prompt: rewriteNested(),
  });
  console.log("nested", rl.tabSize);
  rl.close();
}
