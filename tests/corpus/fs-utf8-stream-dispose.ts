// fs.Utf8Stream[Symbol.dispose]: Node's method body is this.destroy(), so a
// direct call drops the buffered write and closes the descriptor, `using` runs
// it at scope exit, and the disposed stream keeps Node's invalid-state errors
// for write, end and flushSync. The disposer calls whatever `destroy` its
// receiver answers, an asynchronous stream defers the close until 'ready', and
// the class has no [Symbol.asyncDispose].
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

function read(file: string): string {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "<missing>";
}

function report(label: string, run: () => unknown): void {
  try {
    console.log(label, "ok", run());
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    console.log(label, e.name, e.code, e.message);
  }
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(join(tmpdir(), "scr-utf8-stream-dispose-"));
  const kept = join(dir, "kept.log");
  const dropped = join(dir, "dropped.log");
  const awaited = join(dir, "awaited.log");
  const early = join(dir, "early.log");
  const late = join(dir, "late.log");
  const ending = join(dir, "ending.log");
  const flushing = join(dir, "flushing.log");

  const s = new fs.Utf8Stream({ dest: kept, sync: true });
  const events: string[] = [];
  const closed = new Promise<void>((resolve) => {
    s.on("close", () => {
      events.push("close");
      console.log("close listener", events.join(","), JSON.stringify(read(kept)));
      resolve();
    });
  });
  s.write("writable");
  const dispose = s[Symbol.dispose];
  console.log(
    "method",
    typeof dispose,
    JSON.stringify(dispose.name),
    dispose.length,
    s[Symbol.dispose] === dispose,
    s[Symbol.asyncDispose] === undefined,
  );
  console.log("dispose returns", s[Symbol.dispose]());
  console.log("after dispose", s.writing, s.fd > 0, JSON.stringify(read(kept)));
  console.log("dispose again", dispose.call(s));
  report("write", () => s.write("later"));
  report("end", () => s.end());
  report("flushSync", () => s.flushSync());
  report("flush", () => s.flush(() => {}));

  const borrowed = {
    calls: 0,
    destroy(...rest: unknown[]): number {
      borrowed.calls++;
      return 42;
    },
  };
  console.log("borrowed", dispose.call(borrowed as never), borrowed.calls);
  report("borrowed throw", () =>
    dispose.call({
      destroy(): void {
        throw new RangeError("borrowed throw");
      },
    } as never),
  );
  report("no destroy", () => dispose.call({ other: 1 } as never));
  report("destroy not callable", () => dispose.call({ destroy: 42 } as never));
  report("undefined receiver", () => dispose.call(undefined as never));
  report("null receiver", () => dispose.call(null as never));

  let leaked: any = null;
  {
    using buffered = new fs.Utf8Stream({ dest: dropped, minLength: 1000, sync: true });
    buffered.write("dropped");
    console.log("using inside", buffered.writing, JSON.stringify(read(dropped)));
    leaked = buffered;
  }
  report("using write after", () => leaked.write("later"));
  console.log("using after", JSON.stringify(read(dropped)));

  let awaitedStream: any = null;
  async function scoped(): Promise<void> {
    await using stream = new fs.Utf8Stream({ dest: awaited, sync: true });
    stream.write("awaited");
    awaitedStream = stream;
  }
  await scoped();
  report("await using write after", () => awaitedStream.write("later"));
  console.log("awaited", JSON.stringify(read(awaited)));

  await closed;
  const pending = new fs.Utf8Stream({ dest: early });
  const pendingEvents: string[] = [];
  const pendingClosed = new Promise<void>((resolve) => {
    let sawClose = false;
    let sawEbadf = false;
    const settle = (): void => {
      if (sawClose && sawEbadf) resolve();
    };
    pending.on("ready", () => pendingEvents.push("ready"));
    pending.on("error", (err: NodeJS.ErrnoException) => {
      pendingEvents.push("error:" + err.code);
      if (err.code === "EBADF") sawEbadf = true;
      settle();
    });
    pending.on("close", () => {
      pendingEvents.push("close");
      sawClose = true;
      settle();
    });
  });
  console.log("pre-ready", pending.fd, pending.writing);
  console.log("pre-ready dispose", pending[Symbol.dispose]());
  console.log("pre-ready write", pending.write("dropped"));
  console.log("pre-ready dispose again", pending[Symbol.dispose]());
  await pendingClosed;
  console.log(
    "pre-ready events",
    pendingEvents.length,
    pendingEvents.slice().sort().join(","),
    JSON.stringify(read(early)),
  );

  const ready = new fs.Utf8Stream({ dest: late });
  const readyEvents: string[] = [];
  const readyClosed = new Promise<void>((resolve) => {
    ready.on("error", () => readyEvents.push("error"));
    ready.on("close", () => {
      readyEvents.push("close");
      resolve();
    });
  });
  await new Promise<void>((resolve) => ready.on("ready", () => resolve()));
  ready[Symbol.dispose]();
  ready[Symbol.dispose]();
  await readyClosed;
  await new Promise<void>((resolve) => setImmediate(resolve));
  console.log("post-ready events", readyEvents.join(","));

  const ended = new fs.Utf8Stream({ dest: ending });
  const endEvents: string[] = [];
  const onUncaught = (err: NodeJS.ErrnoException): void => {
    endEvents.push("uncaught:" + (err.code ?? err.name));
  };
  process.on("uncaughtException", onUncaught);
  const endClosed = new Promise<void>((resolve) => {
    ended.on("ready", () => endEvents.push("ready"));
    ended.on("finish", () => endEvents.push("finish"));
    ended.on("close", () => {
      endEvents.push("close");
      resolve();
    });
  });
  ended[Symbol.dispose]();
  console.log("pre-ready end", ended.end());
  await endClosed;
  process.off("uncaughtException", onUncaught);
  console.log("pre-ready end events", endEvents.join(","));

  const flushed = new fs.Utf8Stream({ dest: flushing, minLength: 64 });
  const flushEvents: string[] = [];
  const flushedDrained = new Promise<void>((resolve) => {
    flushed.on("ready", () => flushEvents.push("ready"));
    flushed.on("write", (n: number) => flushEvents.push("write:" + n));
    flushed.on("drain", () => {
      flushEvents.push("drain");
      resolve();
    });
  });
  flushed.write("hi");
  flushed.flush();
  await flushedDrained;
  console.log("pre-ready flush", flushEvents.join(","), JSON.stringify(read(flushing)));
  flushed.end();
  await new Promise<void>((resolve) => flushed.on("close", () => resolve()));

  fs.rmSync(dir, { recursive: true, force: true });
}

main();
