import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scr-flags-"));
const file = path.join(dir, "out.txt");

type Failure = { name: string; code: string; message: string };

function describe(error: unknown): string {
  const err = error as Failure;
  return `${err.name} ${err.code} ${err.message}`;
}

function check(label: string, fn: () => void) {
  try {
    fn();
    console.log(label, "ok");
  } catch (error) {
    console.log(label, describe(error));
  }
}

type Options = { flags?: string | number; encoding?: BufferEncoding; windowsHandle?: bigint; fd?: number; mode?: number };

function write(label: string, options: Options, data: string, next: () => void) {
  const target = path.join(dir, `${label}.txt`);
  const stream = fs.createWriteStream(target, options);
  let failed = "";
  stream.on("error", (error) => {
    failed = `${label} error ${describe(error)}`;
  });
  stream.on("close", () => {
    if (failed) console.log(failed);
    else console.log(label, "close", fs.readFileSync(target).toString("hex"));
    next();
  });
  stream.end(data);
}

const writes: [string, Options, string][] = [
  ["numeric", { flags: 577 }, "hi"],
  ["latin1", { encoding: "latin1" }, "héllo"],
  ["utf16le", { encoding: "UTF16LE" as BufferEncoding }, "hi"],
  ["hex", { encoding: "hex" }, "68656c6c6f"],
  ["fraction", { flags: 577.9 }, "hi"],
  ["huge", { flags: 2 ** 40 }, "hi"],
  ["numericString", { flags: "577" }, "hi"],
  ["flushFalse", { flush: false } as unknown as Options, "hi"],
];

check("encoding buffer", () => {
  fs.createWriteStream(path.join(dir, "buffer.txt"), { encoding: "buffer" as BufferEncoding });
});
check("encoding invalid", () => {
  fs.createWriteStream(path.join(dir, "bad.txt"), { encoding: "nope" as BufferEncoding });
});
check("windowsHandle", () => {
  fs.createReadStream(file, { windowsHandle: 5n });
});
check("windowsHandle fd pair", () => {
  fs.createReadStream(file, { fd: 3, windowsHandle: 5n });
});
check("windowsHandle fd pair invalid fd", () => {
  fs.createReadStream(file, { fd: "bad", windowsHandle: 5n } as never);
});
check("fs open before path", () => {
  fs.createWriteStream(undefined as never, { fs: { open: "not-a-fn" } } as unknown as Options);
});
check("fs open with invalid path", () => {
  fs.createWriteStream(undefined as never, { fs: { open: () => {} } } as unknown as Options);
});
const flushGetterFile = path.join(dir, "flush-getter.txt");
const flushThrows: unknown = {
  get flush(): never {
    throw new Error("flush-getter");
  },
};
check("flush getter throws", () => {
  fs.createWriteStream(flushGetterFile, flushThrows as Options);
});
const flushThrowsBeforePath: unknown = {
  get flush(): never {
    throw new Error("flush-getter-path");
  },
};
check("flush getter before path", () => {
  fs.createWriteStream(undefined as never, flushThrowsBeforePath as Options);
});
const readFlushThrows: unknown = {
  get flush(): never {
    throw new Error("read-flush-getter");
  },
};
check("read flush getter throws", () => {
  fs.createReadStream(file, readFlushThrows as Options);
});
const flagsThrows: unknown = {
  get flags(): never {
    throw new Error("flags-getter");
  },
  windowsHandle: 5n,
};
check("flags getter before windowsHandle", () => {
  fs.createWriteStream(undefined as never, flagsThrows as Options);
});
const readStartThrows: unknown = {
  get start(): never {
    throw new Error("start-getter");
  },
  windowsHandle: 5n,
};
check("start getter before windowsHandle", () => {
  fs.createReadStream(undefined as never, readStartThrows as Options);
});
check("fs without open", () => {
  fs.createReadStream(file, { fs: {} } as unknown as Options);
});
check("fs without read", () => {
  fs.createReadStream(file, { fs: { open: () => {} } } as unknown as Options);
});
check("fs write stream without write", () => {
  fs.createWriteStream(file, { fs: { open: () => {} } } as unknown as Options);
});
check("fs read stream without close", () => {
  fs.createReadStream(file, { fs: { open: () => {}, read: () => {} } } as unknown as Options);
});
check("fs write stream without close", () => {
  fs.createWriteStream(file, { fs: { open: () => {}, write: () => {} } } as unknown as Options);
});
const descriptorFile = path.join(dir, "descriptor.txt");
fs.writeFileSync(descriptorFile, "x");
const descriptor = fs.openSync(descriptorFile, "r");
check("fs read stream with fd without read", () => {
  fs.createReadStream(descriptorFile, { fd: descriptor, fs: {}, autoClose: false } as unknown as Options);
});
check("fs write stream with fd without write", () => {
  fs.createWriteStream(descriptorFile, { fd: descriptor, fs: {}, autoClose: false } as unknown as Options);
});
fs.closeSync(descriptor);

const fsBase = {
  open: (p: string, flags: string, mode: number, cb: (...args: never[]) => void) => fs.open(p, flags, mode, cb as never),
  close: (fd: number, cb: (...args: never[]) => void) => fs.close(fd, cb as never),
};
check("fs read getter throws", () => {
  const ops = {
    open: fsBase.open,
    close: fsBase.close,
    get read(): never {
      throw new Error("read-getter");
    },
  };
  fs.createReadStream(path.join(dir, "numeric.txt"), { fs: ops } as unknown as Options);
});
check("fs write getter throws", () => {
  const ops = {
    open: fsBase.open,
    close: fsBase.close,
    get write(): never {
      throw new Error("write-getter");
    },
  };
  fs.createWriteStream(path.join(dir, "getter-write.txt"), { fs: ops } as unknown as Options);
});
check("fs write before writev", () => {
  const ops = {
    open: fsBase.open,
    close: fsBase.close,
    write: 42,
    get writev(): never {
      throw new Error("writev-getter");
    },
  };
  fs.createWriteStream(path.join(dir, "before-writev.txt"), { fs: ops } as unknown as Options);
});
check("fs flushed false without fsync", () => {
  const ops = { open: fsBase.open, write: () => {}, close: fsBase.close };
  fs.createWriteStream(path.join(dir, "flush-false.txt"), { fs: ops, flush: false } as unknown as Options);
});

const inheritedFlags: unknown = Object.create({
  get flags(): never {
    throw new Error("inherited-flags");
  },
});
check("inherited flags getter", () => {
  fs.createWriteStream(path.join(dir, "inherited-flags.txt"), inheritedFlags as any);
});
const inheritedStart: unknown = Object.create({ start: -1 });
check("inherited start", () => {
  fs.createReadStream(path.join(dir, "inherited-start.txt"), inheritedStart as any);
});
check("inherited start write", () => {
  fs.createWriteStream(path.join(dir, "inherited-start-write.txt"), inheritedStart as any);
});

let secondEncodingReads = 0;
const secondEncodingNope = () => ({
  get flags(): string {
    throw new Error("flags-before-second-encoding");
  },
  get encoding(): string {
    secondEncodingReads += 1;
    return secondEncodingReads === 1 ? "latin1" : "nope";
  },
});
check("second encoding read before flags", () => {
  fs.createReadStream(path.join(dir, "second-read.txt"), secondEncodingNope() as any);
});
console.log("second encoding reads", secondEncodingReads);

let secondWriteEncodingReads = 0;
const secondEncodingWriteNope = () => ({
  get flags(): string {
    throw new Error("flags-before-second-write-encoding");
  },
  get encoding(): string {
    secondWriteEncodingReads += 1;
    return secondWriteEncodingReads === 1 ? "latin1" : "nope";
  },
});
check("second write encoding read before flags", () => {
  fs.createWriteStream(path.join(dir, "second-write-read.txt"), secondEncodingWriteNope() as any);
});
console.log("second write encoding reads", secondWriteEncodingReads);

let bufferFirstReads = 0;
const bufferFirst = () => ({
  get flags(): string {
    throw new Error("flags-after-buffer-first");
  },
  get encoding(): string {
    bufferFirstReads += 1;
    return bufferFirstReads === 1 ? "buffer" : "nope";
  },
});
check("buffer first read skips the second", () => {
  fs.createWriteStream(path.join(dir, "buffer-first.txt"), bufferFirst() as any);
});
console.log("buffer first reads", bufferFirstReads);

let bufferSecondReads = 0;
const bufferSecond = () => ({
  flags: "w",
  get encoding(): string {
    bufferSecondReads += 1;
    return bufferSecondReads === 1 ? "latin1" : "buffer";
  },
});
check("second read buffer", () => {
  const stream = fs.createWriteStream(path.join(dir, "buffer-second.txt"), bufferSecond() as any);
  stream.end("hi");
});
console.log("buffer second reads", bufferSecondReads);

function writeOps(write: () => unknown, writev: () => unknown) {
  return {
    open: fsBase.open,
    close: fsBase.close,
    get write(): unknown {
      return write();
    },
    get writev(): unknown {
      return writev();
    },
  };
}

let secondWriteReads = 0;
const writeReadTwice = writeOps(() => {
  secondWriteReads += 1;
  if (secondWriteReads === 2) throw new Error("write-read-2");
  return undefined;
}, () => undefined);
check("fs write read twice", () => {
  fs.createWriteStream(path.join(dir, "write-read-2.txt"), { fs: writeReadTwice } as unknown as Options);
});

let lateWriteReads = 0;
const writeAfterWritev = writeOps(() => {
  lateWriteReads += 1;
  if (lateWriteReads === 2) throw new Error("write-read-2-writev");
  return undefined;
}, () => () => {});
check("fs write read after writev", () => {
  fs.createWriteStream(path.join(dir, "write-after-writev.txt"), { fs: writeAfterWritev } as unknown as Options);
});

let clearReads = 0;
const writeFourth = writeOps(() => {
  clearReads += 1;
  if (clearReads === 4) throw new Error("write-read-4");
  return () => {};
}, () => () => {});
check("fs write read after members", () => {
  fs.createWriteStream(path.join(dir, "write-read-4.txt"), { fs: writeFourth } as unknown as Options);
});

let thirdWritevReads = 0;
const writevThird = writeOps(() => undefined, () => {
  thirdWritevReads += 1;
  if (thirdWritevReads === 3) throw new Error("writev-read-3");
  return () => {};
});
check("fs writev read third", () => {
  fs.createWriteStream(path.join(dir, "writev-read-3.txt"), { fs: writevThird } as unknown as Options);
});

function kinds() {
  const reader = fs.createReadStream(path.join(dir, "numeric.txt"));
  const writer = fs.createWriteStream(path.join(dir, "kind.txt"));
  console.log("read kind", reader instanceof fs.ReadStream, reader instanceof fs.WriteStream);
  console.log("write kind", writer instanceof fs.WriteStream, writer instanceof fs.ReadStream);
  const ReadStreamClass = fs.ReadStream;
  console.log("aliased", reader instanceof ReadStreamClass, writer instanceof ReadStreamClass);
  const boxed: unknown = reader;
  const untypedWriter: unknown = writer;
  console.log("boxed", boxed instanceof fs.ReadStream, untypedWriter instanceof fs.WriteStream);
  const record = { a: 1 };
  console.log("record", record instanceof fs.ReadStream, record instanceof fs.WriteStream);
  const child: unknown = Object.create(reader);
  console.log("chain", child instanceof fs.ReadStream, child instanceof fs.WriteStream);
  const grand: unknown = Object.create(Object.create(writer));
  console.log("chain2", grand instanceof fs.WriteStream, grand instanceof fs.ReadStream);
  let deep: object = reader;
  for (let i = 0; i < 1024; i++) deep = Object.create(deep);
  const deepReader: unknown = deep;
  console.log("chain1024", deepReader instanceof fs.ReadStream, deepReader instanceof fs.WriteStream);
  const deeper: unknown = Object.create(deep);
  console.log("chain1025", deeper instanceof fs.ReadStream, deeper instanceof fs.WriteStream);
  const text: object = "text" as unknown as object;
  console.log("object", text instanceof fs.ReadStream);
  console.log("flush getter created", fs.existsSync(flushGetterFile));
  reader.destroy();
  writer.end("x");
}

function writeMode(label: string, options: Options, next: () => void) {
  const target = path.join(dir, `${label}.txt`);
  const stream = fs.createWriteStream(target, options);
  let failed = "";
  stream.on("error", (error) => {
    failed = `${label} error ${describe(error)}`;
  });
  stream.on("close", () => {
    if (failed) console.log(failed);
    else console.log(label, "close", (fs.statSync(target).mode & 0o777).toString(8));
    next();
  });
  stream.end("hi");
}

async function handles(): Promise<void> {
  const target = path.join(dir, "handle.txt");
  fs.writeFileSync(target, "hi");
  const reading = await fs.promises.open(target, "r");
  check("handle fs", () => {
    reading.createReadStream({ fs: {}, autoClose: false } as unknown as Options);
  });
  check("handle windowsHandle", () => {
    reading.createReadStream({ windowsHandle: 5n } as unknown as Options);
  });
  const inherited: unknown = Object.create({ start: -1 });
  check("handle inherited start", () => {
    reading.createReadStream(inherited as any);
  });
  const writing = await fs.promises.open(path.join(dir, "handle-write.txt"), "w");
  check("handle fs write", () => {
    writing.createWriteStream({ fs: {}, autoClose: false } as unknown as Options);
  });
  const spreadOrder: string[] = [];
  const ordered = () => ({
    get flags(): string {
      spreadOrder.push("flags");
      throw new Error("handle-flags-first");
    },
    get encoding(): string {
      spreadOrder.push("encoding");
      return "nope";
    },
  });
  check("handle own spread order", () => {
    reading.createReadStream(ordered() as any);
  });
  console.log("handle spread order", spreadOrder.length, spreadOrder[0]);
  let ownEncodingReads = 0;
  const ownEncoding = () => ({
    get encoding(): string {
      ownEncodingReads += 1;
      return "nope";
    },
  });
  check("handle own encoding once", () => {
    reading.createReadStream(ownEncoding() as any);
  });
  console.log("handle own encoding reads", ownEncodingReads);
  let inheritedEncodingReads = 0;
  const inheritedEncoding: unknown = Object.create({
    get encoding(): string {
      inheritedEncodingReads += 1;
      return "nope";
    },
  });
  check("handle inherited encoding", () => {
    const stream = reading.createReadStream(inheritedEncoding as any);
    stream.destroy();
  });
  console.log("handle inherited encoding reads", inheritedEncodingReads);
}

let index = 0;
function step() {
  if (index === writes.length) {
    writeMode("negative", { flags: -2147483071, mode: 0o600 }, () =>
      writeMode("negativeRange", { flags: -2147483648, mode: -1 }, () => {
        kinds();
        void handles();
      }),
    );
    return;
  }
  const [label, options, data] = writes[index++]!;
  write(label, options, data, step);
}
step();
