// send() reports on the next tick, where Node reports it, and the queue behind
// an implicit bind runs where Node runs it: a bound send queues its address
// lookup on a plain tick, a send before the bind waits for 'listening', a
// close made meanwhile runs behind both. The payload and the resolver a send
// was given are read when the send runs, as Node reads them.
import * as dgram from "node:dgram";
import { MessageChannel } from "node:worker_threads";
import * as net from "node:net";

type Lookup = (address: string, family: number, cb: (err: NodeJS.ErrnoException | null, ip: string) => void) => void;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const log: string[] = [];
const flush = (label: string): void => {
  console.log(label, log.join(" "));
  log.length = 0;
};

const tickTurn = (): Promise<void> =>
  new Promise((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      const sender = dgram.createSocket("udp4");
      sender.bind(0, "127.0.0.1", () => {
        sender.send("first", port, "127.0.0.1", (_err: Error | null, bytes?: number) =>
          log.push("callback " + bytes),
        );
        log.push("sent");
        process.nextTick(() => {
          log.push("first");
          process.nextTick(() => log.push("nested"));
        });
        process.nextTick(() => log.push("last"));
        queueMicrotask(() => log.push("micro"));
        setTimeout(() => {
          flush("tick");
          sender.close();
          receiver.close();
          resolve();
        }, 40);
      });
    });
  });

const unbound = (): Promise<void> =>
  new Promise((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      setTimeout(() => {
        const sender = dgram.createSocket("udp4");
        sender.on("listening", () => log.push("listening"));
        sender.send("timer", port, "127.0.0.1", (_err: Error | null, bytes?: number) =>
          log.push("callback " + bytes),
        );
        log.push("sent");
        process.nextTick(() => log.push("tick"));
        queueMicrotask(() => log.push("micro"));
        setTimeout(() => {
          flush("unbound");
          sender.close();
          receiver.close();
          resolve();
        }, 150);
      }, 10);
    });
  });

const closes = (): Promise<void> =>
  new Promise((resolve) => {
    const bound = dgram.createSocket("udp4");
    bound.bind(0, "127.0.0.1", () => {
      bound.send("x", 9, "127.0.0.1", () => log.push("callback"));
      bound.close();
      const queued = dgram.createSocket("udp4");
      queued.on("listening", () => log.push("listening"));
      queued.on("close", () => log.push("closed"));
      queued.send("x", 9, "127.0.0.1", () => log.push("queued callback"));
      queued.close();
      process.nextTick(() => log.push("tick"));
      const hostname = dgram.createSocket("udp4");
      hostname.on("listening", () => {
        hostname.send("x", 9, "localhost", () => log.push("hostname callback"));
        hostname.close();
      });
      hostname.bind(0, "127.0.0.1");
      setTimeout(() => {
        flush("close");
        resolve();
      }, 600);
    });
  });

const payloads = (): Promise<void> =>
  new Promise((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.on("message", (msg: Buffer) => log.push("message '" + msg.toString() + "'"));
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      const sender = dgram.createSocket("udp4");
      sender.bind(0, "127.0.0.1", () => {
        const mutable = Buffer.from("abc");
        sender.send(mutable, port, "127.0.0.1", (_err: Error | null, bytes?: number) =>
          log.push("mutable " + bytes),
        );
        mutable[0] = 0x7a;
        const list: unknown[] = [Buffer.from("ab"), "cd"];
        sender.send(list as never, port, "127.0.0.1", (_err: Error | null, bytes?: number) =>
          log.push("list " + bytes),
        );
        list.push(42);
        const { port1 } = new MessageChannel();
        const backing = new ArrayBuffer(8);
        const view = new Uint8Array(backing);
        for (let i = 0; i < 8; i++) view[i] = 97 + i;
        sender.send(view, 2, 3, port, "127.0.0.1", (_err: Error | null, bytes?: number) =>
          log.push("detached " + bytes),
        );
        port1.postMessage(backing, [backing]);
        setTimeout(() => {
          flush("payload");
          port1.close();
          sender.close();
          receiver.close();
          resolve();
        }, 60);
      });
    });
  });

const lookups = (): Promise<void> =>
  new Promise((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      const localhost = dgram.createSocket("udp4");
      localhost.bind(0, "127.0.0.1", () => {
        localhost.send("host", port, "localhost", (_err: Error | null, bytes?: number) =>
          log.push("localhost " + bytes),
        );
        queueMicrotask(() => log.push("micro"));
      });
      const boom = Object.assign(new Error("custom lookup exploded"), { code: "EBOOM" });
      const custom: Lookup = (address, family, cb) => {
        log.push("lookup " + address);
        if (address === "127.0.0.1" || address === "0.0.0.0") cb(null, "127.0.0.1");
        else setTimeout(() => cb(boom, ""), 5);
      };
      const failing = dgram.createSocket({ type: "udp4", lookup: custom });
      failing.bind(0, "127.0.0.1", () => {
        failing.send("x", port, "boom.example", (err: NodeJS.ErrnoException | null) => {
          log.push("custom " + (err === boom ? "same" : "other") + " " + (err && err.code));
        });
        failing.close();
      });
      setTimeout(() => {
        flush("lookup");
        localhost.close();
        receiver.close();
        resolve();
      }, 120);
    });
  });

const bindQueue = (): Promise<void> =>
  new Promise((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      const lookup: Lookup = (address, family, cb) => {
        log.push("lookup " + address);
        if (address === "bad.test") setTimeout(() => cb(Object.assign(new Error("no"), { code: "ENOTFOUND" }), ""), 5);
        else setTimeout(() => cb(null, "127.0.0.1"), 5);
      };
      const sender = dgram.createSocket({ type: "udp4", lookup });
      sender.on("error", (err: NodeJS.ErrnoException) => log.push("error " + err.code));
      sender.bind(0, "bind.test", () => log.push("bind callback"));
      sender.send("hi", port, "target.test", (_err: Error | null, bytes?: number) =>
        log.push("callback " + bytes),
      );
      const failing = dgram.createSocket({ type: "udp4", lookup });
      failing.on("error", (err: NodeJS.ErrnoException) => log.push("error " + err.code));
      failing.bind(0, "bad.test", () => log.push("failed bind callback"));
      failing.send("x", 9, "target.test", () => log.push("failed send callback"));
      setTimeout(() => {
        flush("bind");
        sender.close();
        receiver.close();
        resolve();
      }, 120);
    });
  });

const connects = (): Promise<void> =>
  new Promise((resolve) => {
    const blocked = new net.BlockList();
    blocked.addAddress("127.0.0.1", "ipv4");
    const receiver = dgram.createSocket("udp4");
    receiver.bind(0, "127.0.0.1", () => {
      const port = receiver.address().port;
      const refused = dgram.createSocket({ type: "udp4", sendBlockList: blocked });
      refused.connect(port, "127.0.0.1", () => log.push("completion"));
      refused.on("connect", () => log.push("later listener"));
      const sync = dgram.createSocket("udp4");
      sync.on("listening", () => log.push("sync listening"));
      sync.on("connect", () => log.push("sync connect"));
      sync.connectSync(port, "127.0.0.1");
      const late = dgram.createSocket({
        type: "udp4",
        lookup: (address, family, cb) => {
          log.push("lookup " + address);
          if (address === "target.test") setTimeout(() => cb(Object.assign(new Error("boom"), { code: "EBOOM" }), ""), 10);
          else setTimeout(() => cb(null, "127.0.0.1"), 5);
        },
      });
      late.on("error", (err: NodeJS.ErrnoException) => log.push("error " + err.code));
      late.connect(9, "target.test", () => log.push("late callback"));
      setTimeout(() => {
        late.close();
        log.push("late closed");
      }, 7);
      setTimeout(() => {
        flush("connect");
        refused.close();
        sync.close();
        receiver.close();
        resolve();
      }, 160);
    });
  });


const connectedSend = (): Promise<void> =>
  new Promise((resolve) => {
    const receiver = dgram.createSocket("udp4");
    receiver.on("message", (msg: Buffer) => log.push("message " + msg.toString()));
    receiver.bind(0, "127.0.0.1", () => {
      const sender = dgram.createSocket("udp4");
      sender.connect(receiver.address().port, "127.0.0.1", () => {
        sender.send([Buffer.from("ab"), "cd"], (_err: Error | null, bytes?: number) =>
          log.push("connected " + bytes),
        );
        process.nextTick(() => log.push("nextTick after send"));
        setTimeout(() => {
          flush("connected");
          sender.close();
          receiver.close();
          resolve();
        }, 60);
      });
    });
  });

const lateListening = (): Promise<void> =>
  new Promise((resolve) => {
    const sender = dgram.createSocket({
      type: "udp4",
      lookup: (address: string, family: number, cb: (err: Error | null, ip: string) => void) => {
        log.push("lookup " + address);
        setTimeout(() => cb(null, "127.0.0.1"), 5);
      },
    });
    sender.send("x", 9, "target.test", () => log.push("callback"));
    sender.on("listening", () => log.push("late listening"));
    sender.close();
    sender.on("close", () => {
      log.push("closed");
      setTimeout(() => {
        flush("late listening");
        resolve();
      }, 20);
    });
  });

const bindKernelFailure = (): Promise<void> =>
  new Promise((resolve) => {
    const sock = dgram.createSocket({
      type: "udp4",
      lookup: (address: string, family: number, cb: (err: Error | null, ip: string) => void) => {
        log.push("lookup " + address);
        setTimeout(() => cb(null, "192.0.2.123"), 5);
      },
    });
    sock.on("error", (err: NodeJS.ErrnoException) => log.push("error " + err.code));
    sock.bind(0, "bind.test", () => log.push("failed bind callback"));
    sock.send("x", 9, "127.0.0.1", () => log.push("queued send callback"));
    setTimeout(() => {
      flush("bind failure");
      resolve();
    }, 120);
  });

await tickTurn();
await unbound();
await closes();
await payloads();
await lookups();
await bindQueue();
await connects();
await connectedSend();
await lateListening();
await bindKernelFailure();
