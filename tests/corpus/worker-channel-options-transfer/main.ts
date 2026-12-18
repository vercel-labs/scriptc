import type { MessagePort } from "node:worker_threads";
import { BroadcastChannel, MessageChannel, Worker } from "node:worker_threads";

const workerUrl = new URL("./worker.ts", import.meta.url);

function postWithTransfer(channel: BroadcastChannel, value: unknown, transfer: unknown[]): void {
  const post = channel.postMessage as unknown as (
    this: BroadcastChannel,
    value: unknown,
    transfer: unknown[],
  ) => void;
  post.call(channel, value, transfer);
}

function workerOptions(): void {
  const reads: string[] = [];
  const options: Record<string, unknown> = {};
  for (const name of ["argv", "env", "name", "workerData"]) {
    Object.defineProperty(options, name, {
      get() {
        reads.push(name);
        if (name === "argv") return ["a\u0000b", "plain"];
        if (name === "name") return "getter-name";
        return undefined;
      },
      enumerable: true,
      configurable: true,
    });
  }
  const worker = new Worker(workerUrl, options);
  console.log("getters", reads.length > 0 && reads[0] === "argv");
  const order: string[] = [];
  let seen = 0;
  worker.on("message", (message: unknown) => {
    order.push(`on${seen}`);
    console.log("message", JSON.stringify(message), worker.threadName);
    if (++seen === 1) {
      worker.postMessage("second");
      return;
    }
    console.log("order", order.join(","));
    worker.terminate().then((code: number) => {
      console.log("terminate", code);
      ports();
    });
  });
  worker.prependListener("message", () => order.push("prepend"));
  worker.prependOnceListener("message", () => order.push("prependOnce"));
  worker.on("message", () => order.push("tail"));
}

function ports(): void {
  const channel = new MessageChannel();
  keptPorts.push(channel.port1, channel.port2);
  const surface = channel.port1 as unknown as Record<string, unknown>;
  console.log(
    "prepend-on-port",
    typeof surface["prependListener"],
    String((surface as { [key: symbol]: unknown })[Symbol.toStringTag]),
  );
  channel.port1.on("message", (value: unknown) => console.log("channel", JSON.stringify(value)));
  channel.port1.once("message", () => console.log("channel once"));
  console.log("count", channel.port1.listenerCount("message"), typeof channel.port1.hasRef());
  channel.port2.postMessage(1);
  channel.port2.postMessage(2);
  channel.port1.removeAllListeners();
  console.log("cleared", channel.port1.listenerCount("message"));

  const viaSet = new MessageChannel();
  const collector = new MessageChannel();
  keptPorts.push(viaSet.port1);
  viaSet.port1.on("message", (value: unknown) => console.log("set-through", JSON.stringify(value)));
  collector.port1.on("message", (message: unknown) => {
    const received = (message as { port: MessagePort }).port;
    console.log("set-port", typeof received, received !== null);
    received.postMessage("through");
    received.close();
    collector.port1.close();
    collector.port2.close();
    broadcast(viaSet.port1);
  });
  const post = collector.port2.postMessage as unknown as (
    this: MessagePort,
    value: unknown,
    transfer: unknown,
  ) => boolean;
  let transferReads = 0;
  const innerBag: unknown = { transfer: {} };
  try {
    post.call(collector.port2, 1, innerBag);
    console.log("inner-bag accepted");
  } catch (error) {
    console.log("inner-bag caught", (error as Error).name, (error as Error).message);
  }
  const throwing = {
    get transfer(): unknown {
      transferReads++;
      throw new Error("transfer getter");
    },
  };
  try {
    post.call(collector.port2, "getter", throwing);
    console.log("getter-transfer accepted");
  } catch (error) {
    console.log("getter-transfer caught", (error as Error).message, transferReads);
  }
  const listed = new MessageChannel();
  keptPorts.push(listed.port1);
  post.call(collector.port2, { port: listed.port2 }, new Set([listed.port2]));
  const generated = new MessageChannel();
  const yielded = new MessageChannel();
  keptPorts.push(generated.port1, generated.port2, yielded.port1);
  generated.port1.on("message", (message: unknown) => {
    const port = (message as { port: MessagePort }).port;
    console.log("generator-listed", typeof port, port !== null);
  });
  function* transferable(): Generator<MessagePort> {
    yield yielded.port2;
  }
  post.call(generated.port2, { port: yielded.port2 }, transferable());
}

function broadcast(kept: MessagePort): void {
  const sender = new BroadcastChannel("solo");
  const peer = new BroadcastChannel("solo");
  const methods = sender as unknown as Record<string, unknown>;
  console.log(
    "bc-surface",
    typeof methods["postMessage"],
    typeof methods["close"],
    typeof methods["addEventListener"],
    sender.name,
    String((sender as unknown as Record<symbol, unknown>)[Symbol.toStringTag]),
  );
  console.log("bc-ref", sender.ref() === sender, sender.unref() === sender);
  const buffer = new ArrayBuffer(4);
  let ignoredReads = 0;
  const ignored = {
    get transfer(): unknown {
      ignoredReads++;
      throw new Error("broadcast transfer getter");
    },
  };
  postWithTransfer(sender, { buffer }, [ignored]);
  console.log("broadcast-ignored", ignoredReads);
  peer.onmessage = (event: MessageEvent) => {
    console.log("bc-buffer", (event.data as { buffer: ArrayBuffer }).buffer.byteLength);
    peer.close();
    sender.close();
    try {
      postWithTransfer(sender, { port: kept }, [kept]);
    } catch (error) {
      console.log("bc-closed", (error as Error).name, (error as Error).message);
    }
    many();
  };
  console.log("bc-detached", buffer.byteLength);
}

function many(): void {
  const a = new BroadcastChannel("multi");
  const b = new BroadcastChannel("multi");
  const sender = new BroadcastChannel("multi");
  const got: string[] = [];
  a.onmessage = () => got.push("a");
  b.onmessage = () => got.push("b");
  setTimeout(() => {
    const channel = new MessageChannel();
    try {
      postWithTransfer(sender, { port: channel.port2 }, [channel.port2]);
    } catch (error) {
      console.log("multi-throws", (error as Error).name, (error as Error).message);
    }
    setTimeout(() => {
      console.log("multi-got", JSON.stringify(got));
      a.close();
      b.close();
      sender.close();
      for (const port of [channel.port1, channel.port2]) port.close();
      done();
    }, 20);
  }, 20);
}

let finished = false;
function done(): void {
  if (finished) return;
  finished = true;
  keptPorts.forEach((port) => port.close());
}

const keptPorts: MessagePort[] = [];
workerOptions();
