import * as zlib from "node:zlib";

function shape(value: unknown): string {
  if (!(value instanceof Error)) return `${typeof value} ${String(value)}`;
  const code = (value as NodeJS.ErrnoException).code;
  const cause = value.cause;
  const tail =
    cause === undefined
      ? "no cause"
      : cause instanceof Error
        ? `cause ${cause.name}: ${cause.message}`
        : `cause ${typeof cause} ${String(cause)}`;
  return `${value.name} ${code} "${value.message}" ${tail}`;
}

function track(stream: zlib.Gzip, log: string[], last: string): Promise<void> {
  return new Promise<void>((resolve) => {
    stream.on("data", (chunk: Buffer) => log.push(`data ${chunk.length}`));
    stream.on("error", (error: Error) => {
      log.push(`error ${shape(error)}`);
      if (last === "error") resolve();
    });
    stream.on("close", () => {
      log.push("close");
      if (last === "close") resolve();
    });
  });
}

function encoded(
  label: string,
  options: zlib.ZlibOptions,
  text: string,
  encoding?: BufferEncoding,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const stream = zlib.createGzip(options);
    const parts: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => parts.push(chunk));
    stream.on("end", () => {
      console.log(label, JSON.stringify(zlib.gunzipSync(Buffer.concat(parts)).toString("utf8")));
      resolve();
    });
    stream.on("error", reject);
    if (encoding === undefined) stream.write(text);
    else stream.write(text, encoding);
    stream.end();
  });
}

async function abortedBeforeCreate(): Promise<void> {
  const controller = new AbortController();
  controller.abort(new Error("already"));
  const stream = zlib.createGzip({ signal: controller.signal });
  const log = [
    `destroyed ${stream.destroyed}`,
    `closed ${stream.closed}`,
    `errored ${shape(stream.errored)}`,
  ];
  await track(stream, log, "close");
  console.log("aborted before create", log.join(" | "));
}

async function abortedBeforeWrite(): Promise<void> {
  const controller = new AbortController();
  const stream = zlib.createGzip({ signal: controller.signal });
  const log: string[] = [];
  const done = track(stream, log, "close");
  controller.abort(new Error("before write"));
  log.push(`destroyed ${stream.destroyed}`, `errored ${shape(stream.errored)}`);
  await done;
  console.log("aborted before write", log.join(" | "));
}

async function abortedAfterWrite(): Promise<void> {
  const controller = new AbortController();
  const stream = zlib.createGzip({ signal: controller.signal });
  const log: string[] = [];
  const done = track(stream, log, "close");
  stream.write("hello");
  log.push(`destroyed before ${stream.destroyed}`);
  controller.abort(new RangeError("after write"));
  log.push(`destroyed after ${stream.destroyed}`, `errored ${shape(stream.errored)}`);
  await done;
  console.log("aborted after write", log.join(" | "));
}

async function main(): Promise<void> {
  await encoded("defaultEncoding hex", { defaultEncoding: "hex" }, "68656c6c6f");
  await encoded("defaultEncoding base64", { defaultEncoding: "base64" }, "aGVsbG8=");
  await encoded("defaultEncoding base64url", { defaultEncoding: "base64url" }, "aGVsbG8");
  await encoded("explicit encoding", { defaultEncoding: "hex" }, "68656c6c6f", "utf8");
  const encoding: BufferEncoding = "hex";
  await encoded("defaultEncoding variable", { defaultEncoding: encoding }, "776f726c64");
  try {
    zlib.createGzip({ defaultEncoding: "nope" as BufferEncoding });
  } catch (error) {
    console.log("bad defaultEncoding", shape(error));
  }
  const staticAborted = zlib.createGzip({ signal: AbortSignal.abort(new Error("static")) });
  const staticLog: string[] = [];
  await track(staticAborted, staticLog, "close");
  console.log("static aborted", staticLog.join(" | "));
  await abortedBeforeCreate();
  await abortedBeforeWrite();
  await abortedAfterWrite();
  try {
    zlib.createGzip({ signal: {} as AbortSignal });
  } catch (error) {
    console.log("bad signal", shape(error));
  }
}

main().catch((error: unknown) => console.log("unexpected", shape(error)));
