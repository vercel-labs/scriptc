// A Unix socket pathname may fill sun_path exactly: 108 bytes on Linux and
// 104 on macOS, sizeof(sun_path) on each. listen() accepts that length, the
// socket file appears under the full name and takes a client, and one byte
// more is EINVAL; connect() reads the same address and answers EINVAL for the
// same over-long name. A path with an embedded NUL is EINVAL too. readableAll
// and writableAll chmod the bound file to 0444, 0222, or 0666 at the maximum
// length as well, and neither option keeps the mode bind() created (0777
// masked by the umask set here). The temporary directory is masked so the
// two runs compare.
import * as fs from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface SocketPathOptions {
  path: string;
  readableAll?: boolean;
  writableAll?: boolean;
}

process.umask(0o022);
const dir = fs.mkdtempSync(join(tmpdir(), "scriptc-max-path-"));
const max = process.platform === "darwin" ? 104 : 108;
const mask = (text: string): string => text.split(dir).join("<dir>");
const pathOfLength = (length: number): string => join(dir, "s".repeat(length - dir.length - 1));
const modeOf = (file: string): string => (fs.statSync(file).mode & 0o777).toString(8);

const steps: [string, (next: () => void) => void][] = [];

function step(name: string, fn: (next: () => void) => void): void {
  steps.push([name, fn]);
}

function run(index: number): void {
  if (index === steps.length) {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("done");
    return;
  }
  steps[index]![1](() => run(index + 1));
}

// The maximum length: bound under its full name, default mode from the umask.
step("max listen", (next) => {
  const file = pathOfLength(max);
  const server = net.createServer((socket: net.Socket) => socket.end("echo"));
  const options: SocketPathOptions = { path: file };
  server.listen(options, () => {
    console.log("max listen", file.length, fs.existsSync(file), modeOf(file));
    const client = net.createConnection(file);
    let echoed = "";
    client.on("data", (chunk: Buffer) => {
      echoed += chunk.toString();
    });
    client.on("close", () => {
      console.log("max connect", echoed);
      server.close(() => {
        console.log("max unlinked", fs.existsSync(file));
        next();
      });
    });
  });
});

// One byte past the maximum is EINVAL, and so is an embedded NUL.
step("over length", (next) => {
  const server = net.createServer();
  const options: SocketPathOptions = { path: pathOfLength(max + 1) };
  server.on("error", (error: Error) => {
    const failed = error as NodeJS.ErrnoException;
    console.log("over length", failed.code, mask(failed.message));
    next();
  });
  server.listen(options, () => {
    console.log("over length", "listening");
    server.close(() => next());
  });
});

step("nul", (next) => {
  const server = net.createServer();
  const options: SocketPathOptions = { path: "a\u0000b" };
  server.on("error", (error: Error) => {
    const failed = error as NodeJS.ErrnoException;
    console.log("nul", failed.code, JSON.stringify(failed.message));
    next();
  });
  server.listen(options, () => {
    console.log("nul", "listening");
    server.close(() => next());
  });
});

// The dial reads the same address: the maximum length reaches the kernel
// (ENOENT with no listener there), one byte more is EINVAL.
step("over connect", (next) => {
  const client = net.createConnection(pathOfLength(max + 1));
  client.on("error", (error: Error) => {
    const failed = error as NodeJS.ErrnoException;
    console.log("over connect", failed.code);
    next();
  });
});

step("missing connect", (next) => {
  const file = pathOfLength(max);
  const client = net.createConnection(file);
  client.on("error", (error: Error) => {
    const failed = error as NodeJS.ErrnoException;
    console.log("missing connect", failed.code, mask(failed.message));
    next();
  });
});

// Each option chmods the bound file; the maximum-length name exercises the
// same address the plain listen above did.
step("readableAll", (next) => {
  const file = pathOfLength(max);
  const server = net.createServer();
  const options: SocketPathOptions = { path: file, readableAll: true };
  server.listen(options, () => {
    console.log("readableAll", file.length, modeOf(file));
    server.close(() => {
      console.log("readableAll unlinked", fs.existsSync(file));
      next();
    });
  });
});

step("writableAll", (next) => {
  const file = pathOfLength(max);
  const server = net.createServer();
  const options: SocketPathOptions = { path: file, writableAll: true };
  server.listen(options, () => {
    console.log("writableAll", file.length, modeOf(file));
    server.close(() => {
      console.log("writableAll unlinked", fs.existsSync(file));
      next();
    });
  });
});

step("both", (next) => {
  const file = pathOfLength(max);
  const server = net.createServer();
  const options: SocketPathOptions = { path: file, readableAll: true, writableAll: true };
  server.listen(options, () => {
    console.log("both", file.length, modeOf(file));
    server.close(() => {
      console.log("both unlinked", fs.existsSync(file));
      next();
    });
  });
});

// One byte under the maximum is the control: the same mode, a shorter name.
step("shorter", (next) => {
  const file = pathOfLength(max - 1);
  const server = net.createServer();
  const options: SocketPathOptions = { path: file, readableAll: true };
  server.listen(options, () => {
    console.log("shorter", file.length, modeOf(file));
    server.close(() => {
      console.log("shorter unlinked", fs.existsSync(file));
      next();
    });
  });
});

run(0);
