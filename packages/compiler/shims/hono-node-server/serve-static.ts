// scriptc's built-in implementation of `@hono/node-server/serve-static`
// (2.x): the middleware serves a file under a root directory, with index
// files, precompressed variants, byte ranges and HEAD. It follows the
// published package's control flow, its MIME table (hono's `utils/mime`) and
// its stream-to-Web-Stream bridge, so a Hono app sees the same status,
// headers and body bytes.
import { createReadStream, existsSync, statSync, type ReadStream } from "node:fs";
import { join, resolve } from "node:path";

export type ServeStaticOptions<E = unknown> = {
  /** Root path. A relative path is based on the current working directory,
   * which is also the default. */
  root?: string;
  path?: string;
  index?: string;
  precompressed?: boolean;
  /** Allow percent signs in the routed request path. */
  allowPercentInPath?: boolean;
  rewriteRequestPath?: (path: string, c: ServeStaticContext<E>) => string;
  onFound?: (path: string, c: ServeStaticContext<E>) => void | Promise<void>;
  onNotFound?: (path: string, c: ServeStaticContext<E>) => void | Promise<void>;
};

/** The Hono context members the middleware reads. */
export interface ServeStaticContext<E = unknown> {
  finalized: boolean;
  req: {
    method: string;
    path: string;
    header(name: string): string | undefined;
  };
  header(name: string, value: string, options?: { append?: boolean }): void;
  status(code: number): void;
  body(body: ServeStaticBody, status?: number): Response;
  // The callbacks receive the context itself, which a Hono app typed as its
  // own Env: the middleware cannot name that type from here.
  readonly __context?: E;
}

export type ServeStaticBody = ReadableStream | null;

export type ServeStaticHandler<E = unknown> = (
  c: ServeStaticContext<E>,
  next: () => Promise<void>,
) => Promise<Response | void>;

const COMPRESSIBLE_CONTENT_TYPE_REGEX =
  /^\s*(?:text\/[^;\s]+|application\/(?:javascript|json|xml|xml-dtd|ecmascript|dart|postscript|rtf|tar|toml|vnd\.dart|vnd\.ms-fontobject|vnd\.ms-opentype|wasm|x-httpd-php|x-javascript|x-ns-proxy-autoconfig|x-sh|x-tar|x-virtualbox-hdd|x-virtualbox-ova|x-virtualbox-ovf|x-virtualbox-vbox|x-virtualbox-vdi|x-virtualbox-vhd|x-virtualbox-vmdk|x-www-form-urlencoded)|font\/(?:otf|ttf)|image\/(?:bmp|vnd\.adobe\.photoshop|vnd\.microsoft\.icon|vnd\.ms-dds|x-icon|x-ms-bmp)|message\/rfc822|model\/gltf-binary|x-shader\/x-fragment|x-shader\/x-vertex|[^;\s]+?\+(?:json|text|xml|yaml))(?:[;\s]|$)/i;

const ENCODINGS: Record<string, string> = { br: ".br", zstd: ".zst", gzip: ".gz" };
const ENCODINGS_ORDERED_KEYS = Object.keys(ENCODINGS);

/** hono's base MIME table (`getMimeType`). */
const BASE_MIMES: Record<string, string> = {
  aac: "audio/aac",
  avi: "video/x-msvideo",
  avif: "image/avif",
  av1: "video/av1",
  bin: "application/octet-stream",
  bmp: "image/bmp",
  css: "text/css; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  eot: "application/vnd.ms-fontobject",
  epub: "application/epub+zip",
  gif: "image/gif",
  gz: "application/gzip",
  htm: "text/html; charset=utf-8",
  html: "text/html; charset=utf-8",
  ico: "image/x-icon",
  ics: "text/calendar; charset=utf-8",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  jsonld: "application/ld+json",
  map: "application/json",
  mid: "audio/x-midi",
  midi: "audio/x-midi",
  mjs: "text/javascript; charset=utf-8",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  mpeg: "video/mpeg",
  oga: "audio/ogg",
  ogv: "video/ogg",
  ogx: "application/ogg",
  opus: "audio/opus",
  otf: "font/otf",
  pdf: "application/pdf",
  png: "image/png",
  rtf: "application/rtf",
  svg: "image/svg+xml; charset=utf-8",
  tif: "image/tiff",
  tiff: "image/tiff",
  ts: "video/mp2t",
  ttf: "font/ttf",
  txt: "text/plain; charset=utf-8",
  wasm: "application/wasm",
  webm: "video/webm",
  weba: "audio/webm",
  webmanifest: "application/manifest+json",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
  xhtml: "application/xhtml+xml; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  zip: "application/zip",
  "3gp": "video/3gpp",
  "3g2": "video/3gpp2",
  gltf: "model/gltf+json",
  glb: "model/gltf-binary",
};

function getMimeType(filename: string): string | undefined {
  const match = /\.([a-zA-Z0-9]+?)$/.exec(filename);
  if (match === null) return undefined;
  return BASE_MIMES[match[1]!.toLowerCase()];
}

/** The stream as a Web ReadableStream, as the package's `createStreamBody`
 * builds one (Node 22.7+ would use `Readable.toWeb`; this form needs only
 * the stream's events and the Web Streams constructor). */
function createStreamBody(stream: ReadStream): ReadableStream {
  let controller: ReadableStreamDefaultController | undefined;
  let settled = false;
  const cleanup = (): void => {
    stream.off("data", onData);
    stream.off("error", onError);
    stream.off("end", onTerminate);
    stream.off("close", onTerminate);
  };
  const settle = (callback?: () => void): void => {
    if (settled) return;
    settled = true;
    cleanup();
    if (callback !== undefined) callback();
  };
  const onData = (chunk: Buffer): void => {
    if (settled || controller === undefined) return;
    controller.enqueue(chunk);
    const desired = controller.desiredSize;
    if (desired !== null && desired <= 0) stream.pause();
  };
  const onError = (error: Error): void => settle(() => controller?.error(error));
  const onTerminate = (): void => settle(() => controller?.close());
  return new ReadableStream({
    start(streamController): void {
      controller = streamController;
      stream.on("data", onData);
      stream.on("error", onError);
      stream.on("end", onTerminate);
      stream.on("close", onTerminate);
      stream.pause();
    },
    pull(): void {
      if (!settled) stream.resume();
    },
    cancel(): void {
      settle();
      // An open that is still in flight may fail after this cancel (an
      // unreadable file): keep an error listener until the stream closes,
      // as the package does, so the late error is not uncaught.
      const ignoreError = (): void => {};
      stream.on("error", ignoreError);
      stream.once("close", () => stream.off("error", ignoreError));
      stream.destroy();
    },
  });
}

function getStats(path: string): ReturnType<typeof statSync> | undefined {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

const BYTE_RANGE_PATTERN = /^(?:bytes=)?(?!-$)(\d*)-(\d*)$/;

type ByteRange =
  | { type: "suffix"; length: number }
  | { type: "open-ended"; start: number }
  | { type: "bounded"; start: number; end: number };

function parseByteRange(range: string): ByteRange | undefined {
  const match = BYTE_RANGE_PATTERN.exec(range);
  if (match === null) return undefined;
  const start = match[1] ?? "";
  const end = match[2] ?? "";
  if (start === "") return { type: "suffix", length: Number(end) };
  if (end === "") return { type: "open-ended", start: Number(start) };
  return { type: "bounded", start: Number(start), end: Number(end) };
}

function resolveByteRange(
  spec: ByteRange,
  size: number,
): { start: number; end: number } | undefined {
  if (size === 0) return undefined;
  if (spec.type === "suffix") {
    if (spec.length === 0) return undefined;
    return { start: Math.max(size - spec.length, 0), end: size - 1 };
  }
  const end = spec.type === "bounded" ? Math.min(spec.end, size - 1) : size - 1;
  const start = spec.start;
  if (start >= size || start > end) return undefined;
  return { start, end };
}

function tryDecode(str: string, decoder: (value: string) => string): string {
  try {
    return decoder(str);
  } catch {
    return str.replace(/(?:%[0-9A-Fa-f]{2})+/g, (match) => {
      try {
        return decodeURI(match);
      } catch {
        return match;
      }
    });
  }
}

const tryDecodeURI = (str: string): string => tryDecode(str, decodeURI);

/** The rewritten request path without its leading separators: joining
 * `"/etc/hosts"` with the root names a file under the root, not on the
 * filesystem root, whatever the root is. */
function withoutLeadingSeparators(path: string): string {
  return path.replace(/^[/\\]+/, "");
}

/** Whether a path joined with `root` stays inside it. The check is lexical:
 * both sides are resolved, so `.` and `..` segments are compared the way the
 * path functions read them, and neither side follows a symbolic link: a root
 * that is a link is compared by the path it spells, and a link inside the
 * root that points elsewhere is served through the path that reaches it. The
 * comparison ends at a separator, so a sibling directory such as
 * `public-secret` is not inside `public`. The path functions here are POSIX,
 * like the rest of this middleware. */
function isInsideRoot(root: string, path: string): boolean {
  const rootPath = resolve(root);
  const resolved = resolve(path);
  if (resolved === rootPath) return true;
  return resolved.startsWith(rootPath.endsWith("/") ? rootPath : `${rootPath}/`);
}

export const serveStatic = <E = unknown>(
  options: ServeStaticOptions<E> = {},
): ServeStaticHandler<E> => {
  // An omitted or empty root is the current working directory, never the
  // filesystem root: `join("", "/index.html")` would answer `/index.html`.
  const root = options.root === undefined || options.root === "" ? "./" : options.root;
  const optionPath = options.path;
  if (!existsSync(root)) {
    console.error(`serveStatic: root path '${root}' is not found, are you sure it's correct?`);
  }
  return async (c: ServeStaticContext<E>, next) => {
    if (c.finalized) return next();
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
    let filename: string;
    if (optionPath !== undefined && optionPath !== "") {
      filename = optionPath;
    } else {
      try {
        filename = tryDecodeURI(c.req.path);
        // A percent in the routed path is allowed only for an encoded
        // filename the middleware decodes to the file it names.
        if (c.req.path.includes("%") && options.allowPercentInPath !== true) throw new Error();
        if (/(?:^|[/\\])\.{1,2}(?:$|[/\\])|[/\\]{2,}|\\/.test(filename)) throw new Error();
      } catch {
        if (options.onNotFound !== undefined) await options.onNotFound(c.req.path, c);
        return next();
      }
    }
    const rewritten =
      optionPath === undefined || optionPath === ""
        ? options.rewriteRequestPath !== undefined
          ? options.rewriteRequestPath(filename, c)
          : filename
        : filename;
    // `options.path` and a rewrite are not held to the request path's checks
    // above, so a path that leaves the root is refused here.
    let path = join(root, withoutLeadingSeparators(rewritten));
    if (!isInsideRoot(root, path)) {
      if (options.onNotFound !== undefined) await options.onNotFound(path, c);
      return next();
    }
    let stats = getStats(path);
    if (stats !== undefined && stats.isDirectory()) {
      const indexFile = options.index ?? "index.html";
      path = join(path, indexFile);
      // The configured `index` is joined after the checks above, so it is held
      // to the root here, before anything is read from it.
      if (!isInsideRoot(root, path)) {
        if (options.onNotFound !== undefined) await options.onNotFound(path, c);
        return next();
      }
      stats = getStats(path);
    }
    if (stats === undefined) {
      if (options.onNotFound !== undefined) await options.onNotFound(path, c);
      return next();
    }
    const mimeType = getMimeType(path);
    c.header("Content-Type", mimeType || "application/octet-stream");
    if (
      options.precompressed === true &&
      (mimeType === undefined ||
        mimeType === "application/octet-stream" ||
        COMPRESSIBLE_CONTENT_TYPE_REGEX.test(mimeType))
    ) {
      const accepted = c.req.header("Accept-Encoding") ?? "";
      const acceptEncodingSet = new Set(accepted.split(",").map((encoding) => encoding.trim()));
      for (const encoding of ENCODINGS_ORDERED_KEYS) {
        if (!acceptEncodingSet.has(encoding)) continue;
        // A path that is the root itself reaches this branch (`join(root, "")`
        // names it), and the suffix makes its variant a sibling of the root:
        // the variant is held to the root before it is read.
        const variantPath = path + ENCODINGS[encoding]!;
        if (!isInsideRoot(root, variantPath)) continue;
        const precompressedStats = getStats(variantPath);
        if (precompressedStats !== undefined) {
          c.header("Content-Encoding", encoding);
          c.header("Vary", "Accept-Encoding", { append: true });
          stats = precompressedStats;
          path = variantPath;
          break;
        }
      }
    }
    let result: Response | void;
    const size = stats.size;
    const range = c.req.header("range") ?? "";
    c.header("Last-Modified", stats.mtime.toUTCString());
    if (c.req.method === "HEAD") {
      c.header("Content-Length", size.toString());
      c.status(200);
      result = c.body(null);
    } else if (range === "") {
      c.header("Content-Length", size.toString());
      result = c.body(createStreamBody(createReadStream(path)), 200);
    } else {
      c.header("Accept-Ranges", "bytes");
      const resolvedRange = resolveByteRange(
        parseByteRange(range) ?? { type: "open-ended", start: 0 },
        size,
      );
      if (resolvedRange === undefined) {
        c.header("Content-Range", `bytes */${size}`);
        result = c.body(null, 416);
      } else {
        const { start, end } = resolvedRange;
        const chunkSize = end - start + 1;
        const stream = createReadStream(path, { start, end });
        c.header("Content-Length", chunkSize.toString());
        c.header("Content-Range", `bytes ${start}-${end}/${size}`);
        result = c.body(createStreamBody(stream), 206);
      }
    }
    if (options.onFound !== undefined) await options.onFound(path, c);
    return result;
  };
};
