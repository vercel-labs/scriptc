// createZstdDecompress with rejectGarbageAfterEnd reports input that
// continues past the end of a complete frame the way Node does: the
// ERR_TRAILING_JUNK_AFTER_STREAM_END TypeError with no errno. The junk may
// arrive in the frame's own write, a later write, or as zero padding, and
// more frames after the first are not junk. Without the option the trailing
// bytes are ignored, as before. A decompressor's own failure keeps Node's
// Error with its numeric errno, and the callback form with the option reports
// the same trailing-junk TypeError as the stream.
import * as zlib from "node:zlib";

function describe(error: unknown): string {
  const e = error as NodeJS.ErrnoException;
  const typeError = e instanceof TypeError;
  return `${e.name} code=${e.code} errno=${e.errno} typeError=${typeError} ${JSON.stringify(e.message)}`;
}

function decompress(label: string, chunks: Buffer[], reject: boolean): Promise<void> {
  return new Promise((resolve) => {
    const stream: zlib.ZstdDecompress = zlib.createZstdDecompress({
      rejectGarbageAfterEnd: reject,
    });
    const parts: Buffer[] = [];
    const events: string[] = [];
    stream.on("data", (chunk: Buffer) => parts.push(chunk));
    stream.on("error", (error: unknown) => events.push(`error ${describe(error)}`));
    stream.on("end", () => events.push(`end ${Buffer.concat(parts).toString()}`));
    stream.on("close", () => {
      console.log(label, events.join(" | "));
      resolve();
    });
    for (const chunk of chunks) stream.write(chunk);
    stream.end();
  });
}

const packed = zlib.zstdCompressSync("hello");
const junk = Buffer.from("junk");

await decompress("clean", [packed], true);
await decompress("junk in one write", [Buffer.concat([packed, junk])], true);
await decompress("junk in a later write", [packed, junk], true);
await decompress("zero padding", [Buffer.concat([packed, Buffer.alloc(8)])], true);
await decompress("second frame", [Buffer.concat([packed, zlib.zstdCompressSync("again")])], true);
await decompress("junk not rejected", [Buffer.concat([packed, junk])], false);
await decompress("truncated", [packed.subarray(0, packed.length - 3)], true);
await decompress("not a frame", [Buffer.from("not a frame")], true);

await new Promise<void>((resolve) => {
  zlib.zstdDecompress(Buffer.concat([packed, junk]), { rejectGarbageAfterEnd: true }, (error, out) => {
    console.log("callback", error ? describe(error) : `ok ${out.toString()}`, typeof out);
    resolve();
  });
});
