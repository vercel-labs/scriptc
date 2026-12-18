// A stdin-typed receiver expression is always evaluated before the native
// stdin call, and readline's stdin input shortcut evaluates its expression
// too, so an authorizing helper's throw is not skipped. The shapes stay in
// the static tier under --strict.
import { createInterface } from "node:readline";

function denied(what: string): typeof process.stdin {
  throw new Error(what);
}

const holder = {
  get stream(): typeof process.stdin {
    throw new Error("getter denied");
  },
};

export function pause(): void { denied("pause").pause() }
export function encoding(): void { denied("encoding").setEncoding("utf8") }
export function read(): Uint8Array | null { return denied("read").read() }
export function iface(): void { createInterface({ input: denied("readline") }) }
export function getter(): void { holder.stream.pause() }

pause();
encoding();
read();
iface();
getter();
