// respondWithFD over caller-opened FIFOs. Node's descriptor form cannot read
// a FIFO at all (its positional read fails on a pipe), so these are this
// runtime's own contracts: an explicit length is the byte budget, a borrowed
// descriptor stays open when the response is cancelled, and a blocking
// descriptor is read without parking the event loop.
import * as http2 from "node:http2";
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

// open(2) close-on-exec: the typings here omit it, the value is per platform.
const O_CLOEXEC = process.platform === "darwin" ? 0x1000000 : 0x80000;

const lines: string[] = [];
const dir = fs.mkdtempSync(join(tmpdir(), "h2-fd-fifo-"));
const makeFifo = (name: string): Promise<void> =>
  new Promise((resolve) => {
    const made = spawn("mkfifo", [join(dir, name)], { stdio: "ignore" });
    made.on("error", () => resolve());
    made.on("exit", () => resolve());
  });

const connect = (server: http2.Http2Server): http2.ClientHttp2Session =>
  http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

const canStat = (fd: number): boolean => {
  try {
    fs.fstatSync(fd);
    return true;
  } catch {
    return false;
  }
};

const drainFifo = (fifo: string): void => {
  const fd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const buf = Buffer.alloc(1);
  const until = Date.now() + 3200;
  while (Date.now() < until) {
    try {
      fs.readSync(fd, buf, 0, 1, null);
    } catch {}
    const next = Date.now() + 1;
    while (Date.now() < next) {}
  }
  fs.closeSync(fd);
};

if (process.argv[2] === "drain") {
  drainFifo(process.argv[3]!);
  process.exit(0);
}

(async (): Promise<void> => {
  await makeFifo("wait");
  await makeFifo("budget");
  await makeFifo("blocking");
  await makeFifo("cloexec");
  await makeFifo("drained");

  {
    const fifo = join(dir, "drained");
    const holder = spawn("/bin/sh", ["-c", `exec 3>'${fifo}'; sleep 8`], { stdio: "ignore" });
    holder.on("error", () => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    const fd = fs.openSync(fifo, fs.constants.O_RDONLY);
    const writer = fs.openSync(fifo, "w");
    const started = Date.now();
    let last = started;
    let stall = 0;
    const clock = setInterval(() => {
      const now = Date.now();
      if (now - started > 300 && now - last > stall) stall = now - last;
      last = now;
    }, 5);
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.respondWithFD(fd, { ":status": 200 });
      stream.on("error", () => {});
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const client = connect(server);
        const request = client.request({ ":path": "/" });
        request.on("error", () => {});
        request.resume();
        const drainer = spawn(process.execPath, [process.argv[1]!, "drain", fifo], {
          stdio: "ignore",
        });
        drainer.on("error", () => {});
        const feed = setInterval(() => {
          try {
            fs.writeSync(writer, "x");
          } catch {}
        }, 1);
        spawn("/bin/sh", ["-c", `sleep 3.4; dd if=/dev/zero bs=1024 count=1 2>/dev/null > '${fifo}'; sleep 0.3`], {
          stdio: "ignore",
        });
        setTimeout(() => clearInterval(feed), 3000);
        setTimeout(() => {
          clearInterval(clock);
          lines.push(`drained loop stall under 250 ${stall < 250}`);
          drainer.kill();
          client.destroy();
          server.close(() => resolve());
          fs.closeSync(writer);
          fs.closeSync(fd);
          holder.kill();
        }, 3800);
      });
    });
  }

  // A borrowed descriptor's private duplicate is close-on-exec: a child
  // spawned while the wait is outstanding sees no readable copy of the FIFO.
  {
    const fifo = join(dir, "cloexec");
    const fd = fs.openSync(
      fifo,
      fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | O_CLOEXEC,
    );
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.respondWithFD(fd, { ":status": 200 });
      stream.on("error", () => {});
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const client = connect(server);
        const request = client.request({ ":path": "/" });
        request.on("error", () => {});
        request.resume();
        setTimeout(() => {
          const child = spawn("/bin/sh", ["-c", 'for f in /proc/self/fd/*; do readlink "$f"; done'], {
            stdio: ["ignore", "pipe", "ignore"],
          });
          let out = "";
          child.stdout?.on("data", (chunk: Buffer) => (out += String(chunk)));
          child.on("error", () => {});
          child.on("close", () => {
            lines.push(`wait child saw fifo ${out.includes(fifo)}`);
            client.destroy();
            server.close(() => {});
            fs.closeSync(fd);
            resolve();
          });
        }, 150);
      });
    });
  }

  // A wait with no writer outstanding: cancelling the response must leave the
  // caller's descriptor open.
  {
    const fd = fs.openSync(join(dir, "wait"), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.respondWithFD(fd, { ":status": 200 });
      stream.on("error", () => {});
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const client = connect(server);
        const request = client.request({ ":path": "/" });
        request.on("error", () => {});
        request.resume();
        setTimeout(() => {
          client.destroy();
          server.close(() => {});
          setTimeout(() => {
            lines.push(`cancelled fd open ${canStat(fd)}`);
            resolve();
          }, 100);
        }, 150);
      });
    });
  }

  // An explicit length bounds a non-regular source: the writer produces more
  // bytes than the response may send.
  {
    const fifo = join(dir, "budget");
    const writer = spawn(
      "/bin/sh",
      ["-c", `exec 3>'${fifo}'; sleep 0.15; printf abcdefgh >&3; sleep 0.4`],
      { stdio: "ignore" },
    );
    writer.on("error", () => {});
    const fd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.respondWithFD(fd, { ":status": 200 }, { length: 4 });
      stream.on("error", () => {});
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const client = connect(server);
        const request = client.request({ ":path": "/" });
        let body = "";
        request.on("data", (chunk: Buffer) => (body += String(chunk)));
        request.on("error", () => {});
        request.on("end", () => {
          lines.push(`budget body ${JSON.stringify(body)}`);
          lines.push(`budget fd open ${canStat(fd)}`);
          client.destroy();
          server.close(() => resolve());
        });
        request.resume();
      });
    });
  }

  // A blocking descriptor with a connected but silent writer: the read waits
  // outside the event loop, so a timer still runs on time.
  {
    const fifo = join(dir, "blocking");
    const writer = spawn(
      "/bin/sh",
      ["-c", `exec 3>'${fifo}'; sleep 0.8; printf z >&3; sleep 0.3`],
      { stdio: "ignore" },
    );
    writer.on("error", () => {});
    const fd = fs.openSync(fifo, fs.constants.O_RDONLY);
    const started = Date.now();
    let early = false;
    const timer = setInterval(() => {
      if (Date.now() - started < 500) early = true;
    }, 50);
    const server = http2.createServer();
    server.on("stream", (stream) => {
      stream.respondWithFD(fd, { ":status": 200 }, { length: 1 });
      stream.on("error", () => {});
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const client = connect(server);
        const request = client.request({ ":path": "/" });
        let body = "";
        request.on("data", (chunk: Buffer) => (body += String(chunk)));
        request.on("error", () => {});
        request.on("end", () => {
          clearInterval(timer);
          lines.push(`blocking body ${JSON.stringify(body)}`);
          lines.push(`blocking timer early ${early}`);
          client.destroy();
          server.close(() => resolve());
        });
        request.resume();
      });
    });
  }

  for (const line of lines.sort()) console.log(line);
})();
