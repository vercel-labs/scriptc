// A signal listener running in a Node island throws: Node's emit hands the
// SAME error value to the emitting caller, so a native catch block sees a
// real Error — `instanceof Error` (and `instanceof TypeError` for a
// TypeError), `name`, `message`, `code`, `String(error)` and a stack whose
// first line names it — and the value survives a re-throw: the next catch's
// typed read sees the same Error.
import { onThrowKind } from "process-signal";

onThrowKind("SIGUSR1", "error", "plain");
onThrowKind("SIGUSR2", "type", "typed");
onThrowKind("SIGHUP", "custom", "custom");

function report(signal: string, error: unknown): void {
  const e = error as Error & { code?: unknown };
  console.log(
    signal,
    e instanceof Error,
    e instanceof TypeError,
    e.name,
    JSON.stringify(e.message),
    String(e.code),
    JSON.stringify(String(e)),
    JSON.stringify(String(e.stack).split("\n")[0]),
  );
}

try {
  process.emit("SIGUSR1");
} catch (error) {
  report("SIGUSR1", error);
}
try {
  process.emit("SIGUSR2");
} catch (error) {
  report("SIGUSR2", error);
}
try {
  process.emit("SIGHUP");
} catch (error) {
  report("SIGHUP", error);
}

// The value a listener threw is still an Error after a re-throw.
try {
  try {
    process.emit("SIGUSR2");
  } catch (error) {
    throw error;
  }
} catch (final) {
  const e = final as Error;
  console.log("rethrow", e instanceof Error, JSON.stringify(e.message));
}
process.exit(0);
