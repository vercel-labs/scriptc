// Writable.fromWeb: a first argument that is not a WritableStream throws
// Node's ERR_INVALID_ARG_TYPE with the received value named, and a
// throwing `aborted` getter on options.signal propagates its own exception
// instead of being replaced by the argument-type error.
import { Writable } from "node:stream";

const log = [];
const label = (value) => (value === null ? "null" : typeof value);

for (const value of [123, null, undefined, "text", {}, true, 1n]) {
  try {
    Writable.fromWeb(value);
    log.push(`${label(value)} accepted`);
  } catch (error) {
    log.push(`${label(value)} ${error.name} ${error.code} ${error.message}`);
  }
}

const signal = {
  get aborted() {
    throw new Error("getter-boom");
  },
};
try {
  Writable.fromWeb(new WritableStream({ write() {} }), { signal });
  log.push("getter accepted");
} catch (error) {
  log.push(`getter ${error.name} ${error.code} ${error.message}`);
}

for (const line of log) console.log(line);
