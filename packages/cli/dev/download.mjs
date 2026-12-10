// Downloads the pinned Node.js release and installs its single executable.
//
// The archive's SHA-256 is compiled into node-manifest.json; it is never
// fetched beside the binary. A download is streamed to a private temporary
// file while it is hashed, checked against the pin and the pinned size, and
// only then read for its one `bin/node` member. The member is written to a
// temporary file in the cache, made executable and renamed into place, so a
// reader never sees a half-written binary. An install lock makes concurrent
// first runs wait instead of racing.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  chmodSync,
  closeSync,
  createReadStream,
  existsSync,
  openSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { readdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createGunzip } from "node:zlib";
import { ensurePrivateDirectory } from "./paths.mjs";
import { extractTarEntry } from "./tar.mjs";
import { extractZipEntry } from "./zip.mjs";

const FETCH_TIMEOUT_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = 10 * 60 * 1000;
const LOCK_STALE_MS = 10 * 60 * 1000;

/** The cache directory of one platform's pinned Node.js version. */
export function nodeInstallDirectory(cacheRoot, version, platformKey) {
  return join(cacheRoot, `v${version}`, platformKey);
}

export function nodeBinaryPath(cacheRoot, version, platformKey, binary = "node") {
  return join(nodeInstallDirectory(cacheRoot, version, platformKey), binary);
}

/** Whether `url` may be fetched: HTTPS always, plain HTTP only for a loopback
 * host and only when the caller compiled the test exception in. */
export function allowedNodeUrl(url, allowTestHttp) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol !== "http:") return false;
  if (!allowTestHttp) return false;
  return (
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]"
  );
}

async function acquireLock(directory) {
  ensurePrivateDirectory(directory);
  const path = join(directory, ".install.lock");
  const began = Date.now();
  for (;;) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeSync(fd, `${process.pid}\n`);
      return () => {
        try {
          closeSync(fd);
        } catch {
          // The descriptor is already closed.
        }
        try {
          unlinkSync(path);
        } catch {
          // Another process reclaimed a stale lock; nothing to remove.
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      try {
        const info = statSync(path);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          unlinkSync(path);
          continue;
        }
      } catch (statError) {
        if (statError?.code === "ENOENT") continue;
        throw statError;
      }
      if (Date.now() - began > LOCK_WAIT_MS)
        throw new Error(`timed out waiting for another scriptc dev install (${path})`);
      await delay(100);
    }
  }
}

/** Removes temporary files a crashed install left behind. */
async function clearStaleTemporaries(directory) {
  let names;
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(".node-")) continue;
    const path = join(directory, name);
    try {
      const info = await stat(path);
      if (Date.now() - info.mtimeMs > LOCK_STALE_MS) await rm(path, { force: true });
    } catch {
      // A concurrent installer owns or removed it.
    }
  }
}

async function downloadToFile(url, path, expectedSize, onProgress, allowTestHttp) {
  if (!allowedNodeUrl(url, allowTestHttp)) throw new Error(`refusing to download from ${url}`);
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`downloading ${url} failed: HTTP ${response.status}`);
  if (!allowedNodeUrl(response.url, allowTestHttp))
    throw new Error(`refusing a redirect from ${url} to ${response.url}`);
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader !== null && Number(lengthHeader) !== expectedSize)
    throw new Error(
      `downloading ${url}: expected ${expectedSize} bytes, the server reported ${lengthHeader}`,
    );
  const hash = createHash("sha256");
  let written = 0;
  const sink = createWriteStream(path, { flags: "wx", mode: 0o600 });
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      written += chunk.length;
      onProgress?.(written, expectedSize);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body), meter, sink);
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
  if (written !== expectedSize) {
    await rm(path, { force: true });
    throw new Error(`downloading ${url}: received ${written} of ${expectedSize} bytes`);
  }
  return hash.digest("hex");
}

async function extractMember(archivePath, entry, destination) {
  if (entry.format === "zip") return extractZipEntry(archivePath, entry.member, destination);
  // The tar reader seeks to a member's header, so decompress to a private
  // temporary file first. The archive and the tar are both removed by the
  // caller's finally block.
  const tarPath = `${archivePath}.tar`;
  try {
    await pipeline(
      createReadStream(archivePath),
      createGunzip(),
      createWriteStream(tarPath, { flags: "wx", mode: 0o600 }),
    );
  } catch (error) {
    try {
      unlinkSync(tarPath);
    } catch {
      // Nothing was written.
    }
    throw error;
  }
  try {
    return await extractTarEntry(tarPath, entry.member, destination);
  } finally {
    try {
      unlinkSync(tarPath);
    } catch {
      // The pipeline failed before it created the file.
    }
  }
}

/** Ensures the pinned Node.js binary for `platformKey` is installed in
 * `cacheRoot`, downloading and verifying it when necessary. */
export async function ensureNodeBinary({
  version,
  platformKey,
  entry,
  cacheRoot,
  mirrorBase,
  onProgress,
  allowTestHttp = false,
}) {
  const directory = nodeInstallDirectory(cacheRoot, version, platformKey);
  const target = join(directory, entry.binary);
  if (existsSync(target)) return target;
  const release = await acquireLock(directory);
  try {
    if (existsSync(target)) return target;
    await clearStaleTemporaries(directory);
    const archiveName = basename(new URL(entry.url).pathname);
    const url = mirrorBase ? new URL(archiveName, mirrorBase).href : entry.url;
    const downloadPath = join(directory, `.node-${process.pid}.download`);
    const tempPath = join(directory, `.node-${process.pid}.tmp`);
    try {
      const digest = await downloadToFile(
        url,
        downloadPath,
        entry.sizeBytes,
        onProgress,
        allowTestHttp,
      );
      if (digest !== entry.sha256)
        throw new Error(
          `downloading ${url}: SHA-256 ${digest} does not match the pinned ${entry.sha256}`,
        );
      const found = await extractMember(downloadPath, entry, tempPath);
      if (!found) throw new Error(`the Node.js archive has no member '${entry.member}'`);
      if (process.platform !== "win32") chmodSync(tempPath, 0o755);
      await rename(tempPath, target);
    } finally {
      for (const path of [downloadPath, tempPath]) {
        try {
          unlinkSync(path);
        } catch {
          // Already renamed or never created.
        }
      }
    }
    return target;
  } finally {
    release();
  }
}

/** The version a Node.js binary reports, or null when it does not run. */
export async function nodeBinaryVersion(binary) {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 15_000 });
  if (result.error || result.status !== 0) return null;
  return (result.stdout ?? "").trim().replace(/^v/, "");
}

export function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}
