import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import {
  allowedNodeUrl,
  ensureNodeBinary,
  nodeInstallDirectory,
  prepareNodeCache,
  verifyNodeBinaryFile,
} from "../dev/download.mjs";
import { nodePlatformKey, resolveNodeBinary } from "../dev/node-binary.mjs";
import { assertSafeAncestors, ensurePrivateDirectory, nodeCacheRoot } from "../dev/paths.mjs";
import { extractTarEntry } from "../dev/tar.mjs";
import { extractZipEntry } from "../dev/zip.mjs";

const temporary: string[] = [];
const servers: Server[] = [];

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "scriptc-dev-download-"));
  temporary.push(path);
  return path;
}

afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** A ustar header for one member. */
function tarHeader(name: string, size: number, type = "0"): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000644\0", 100, "ascii");
  header.write("0001000\0", 108, "ascii");
  header.write("0001000\0", 116, "ascii");
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
  header.write("00000000000\0", 136, "ascii");
  header.write("        ", 148, "ascii");
  header.write(type, 156, "ascii");
  header.write("ustar\0", 257, "ascii");
  header.write("00", 263, "ascii");
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  return header;
}

function padding(size: number): Buffer {
  const remainder = size % 512;
  return remainder === 0 ? Buffer.alloc(0) : Buffer.alloc(512 - remainder);
}

function makeTar(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    blocks.push(tarHeader(entry.name, entry.data.length), entry.data, padding(entry.data.length));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

/** A zip with stored (uncompressed) members. */
function makeZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const localBlock = Buffer.concat([local, name, entry.data]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    locals.push(localBlock);
    offset += localBlock.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

async function mockServer(
  body: Buffer,
  options: { truncateAt?: number; reportLength?: number; omitLength?: boolean } = {},
): Promise<{ base: string; requests: () => number }> {
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      ...(options.omitLength ? {} : { "content-length": `${options.reportLength ?? body.length}` }),
    });
    if (options.truncateAt !== undefined) {
      response.write(body.subarray(0, options.truncateAt));
      response.destroy();
      return;
    }
    response.end(body);
  });
  servers.push(server);
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no server address");
  return { base: `http://127.0.0.1:${address.port}/`, requests: () => requests };
}

const member = "node-v24.22.1-linux-x64/bin/node";
const fakeNode = Buffer.from("#!/bin/sh\necho v24.22.1\n");
const fakeNodeSha256 = createHash("sha256").update(fakeNode).digest("hex");

function entryFor(url: string, sha256: string, size: number) {
  return {
    url,
    sha256,
    sizeBytes: size,
    format: "tar.gz",
    member,
    binary: "node",
    binarySize: fakeNode.length,
    binarySha256: fakeNodeSha256,
  };
}

/** Installs a planted executable in `cacheRoot` for the current platform and
 * resolves Node.js with `env`, returning the result and the marker path. */
async function resolveWithPlantedCache(env: Record<string, string>) {
  const platformKey = nodePlatformKey();
  if (platformKey === null) return null;
  const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
  const sha256 = createHash("sha256").update(archive).digest("hex");
  const server = await mockServer(archive);
  const cacheRoot = nodeCacheRoot(env);
  const directoryPath = nodeInstallDirectory(cacheRoot, "24.22.1", platformKey);
  mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
  const marker = join(directoryPath, "executed");
  const planted = join(directoryPath, "node");
  writeFileSync(planted, `#!/bin/sh\nprintf planted > ${JSON.stringify(marker)}\n`);
  chmodSync(planted, 0o755);
  const savedPath = process.env["PATH"];
  process.env["PATH"] = directory();
  try {
    const result = await resolveNodeBinary({
      projectRoot: directory(),
      env,
      quiet: true,
      cacheRoot,
      allowTestHttp: true,
      manifest: {
        nodeVersion: "24.22.1",
        platforms: {
          [platformKey]: entryFor(`${server.base}node.tar.gz`, sha256, archive.length),
        },
      },
    });
    return { result, marker, planted };
  } finally {
    if (savedPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = savedPath;
  }
}

describe("url policy", () => {
  test("accepts HTTPS and loopback HTTP only with the test exception", () => {
    expect(allowedNodeUrl("https://nodejs.org/dist/v24.22.1/node.tar.gz", false)).toBe(true);
    expect(allowedNodeUrl("http://127.0.0.1:1/node.tar.gz", false)).toBe(false);
    expect(allowedNodeUrl("http://127.0.0.1:1/node.tar.gz", true)).toBe(true);
    expect(allowedNodeUrl("http://localhost:1/node.tar.gz", true)).toBe(true);
    expect(allowedNodeUrl("http://example.com/node.tar.gz", true)).toBe(false);
    expect(allowedNodeUrl("ftp://example.com/node.tar.gz", true)).toBe(false);
  });
});

describe("installing the pinned Node.js binary", () => {
  test("downloads, verifies the pinned hash, and installs only the executable", async () => {
    const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const server = await mockServer(archive);
    const cacheRoot = directory();
    const binary = await ensureNodeBinary({
      version: "24.22.1",
      platformKey: "linux-x64-gnu",
      entry: entryFor(`${server.base}node-v24.22.1-linux-x64.tar.gz`, sha256, archive.length),
      cacheRoot,
      allowTestHttp: true,
    });
    expect(binary).toBe(join(nodeInstallDirectory(cacheRoot, "24.22.1", "linux-x64-gnu"), "node"));
    expect(readFileSync(binary)).toEqual(fakeNode);
    if (process.platform !== "win32") expect(statSync(binary).mode & 0o777).toBe(0o755);
    const installed = readFileSync(binary);
    expect(installed).toEqual(fakeNode);
  });

  test("rejects a checksum mismatch and leaves no binary behind", async () => {
    const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
    const server = await mockServer(archive);
    const cacheRoot = directory();
    const wrong = "0".repeat(64);
    await expect(
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry: entryFor(`${server.base}node.tar.gz`, wrong, archive.length),
        cacheRoot,
        allowTestHttp: true,
      }),
    ).rejects.toThrow(/SHA-256/);
    expect(
      existsSync(join(nodeInstallDirectory(cacheRoot, "24.22.1", "linux-x64-gnu"), "node")),
    ).toBe(false);
  });

  test("rejects a partial download", async () => {
    const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const server = await mockServer(archive, { truncateAt: Math.floor(archive.length / 2) });
    const cacheRoot = directory();
    await expect(
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry: entryFor(`${server.base}node.tar.gz`, sha256, archive.length),
        cacheRoot,
        allowTestHttp: true,
      }),
    ).rejects.toThrow();
    expect(
      existsSync(join(nodeInstallDirectory(cacheRoot, "24.22.1", "linux-x64-gnu"), "node")),
    ).toBe(false);
  });

  test("rejects an archive member that escapes the cache", async () => {
    const path = join(directory(), "escape.tar");
    writeFileSync(path, makeTar([{ name: "../escape", data: fakeNode }]));
    await expect(extractTarEntry(path, "../escape", join(directory(), "out"))).rejects.toThrow(
      /unsafe archive member|escapes the archive/,
    );
  });

  test("an install refuses a manifest member that escapes the cache", async () => {
    const archive = gzipSync(makeTar([{ name: "../escape", data: fakeNode }]));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const server = await mockServer(archive);
    const cacheRoot = directory();
    const entry = {
      ...entryFor(`${server.base}node.tar.gz`, sha256, archive.length),
      member: "../escape",
    };
    await expect(
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry,
        cacheRoot,
        allowTestHttp: true,
      }),
    ).rejects.toThrow(/unsafe archive member|escapes the archive/);
    expect(existsSync(join(cacheRoot, "escape"))).toBe(false);
  });

  test("writes a zip member and rejects traversal in a zip", async () => {
    const safe = join(directory(), "safe.zip");
    writeFileSync(safe, makeZip([{ name: "node-v24.22.1-win-x64/node.exe", data: fakeNode }]));
    const destination = join(directory(), "node.exe");
    await expect(
      extractZipEntry(safe, "node-v24.22.1-win-x64/node.exe", destination),
    ).resolves.toBe(true);
    expect(readFileSync(destination)).toEqual(fakeNode);

    const unsafe = join(directory(), "unsafe.zip");
    writeFileSync(unsafe, makeZip([{ name: "../escape.exe", data: fakeNode }]));
    await expect(
      extractZipEntry(unsafe, "../escape.exe", join(directory(), "out.exe")),
    ).rejects.toThrow(/unsafe archive member|escapes the archive/);
  });

  test("rejects a zip member that declares more than the member limit", async () => {
    // The central directory's uncompressed size is the archive's word. A
    // hostile or corrupt archive can claim gigabytes for a few bytes of
    // deflate data; the reader refuses the claim before inflating anything.
    const archive = makeZip([{ name: "node-v24.22.1-win-x64/node.exe", data: fakeNode }]);
    const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(central).toBeGreaterThanOrEqual(0);
    archive.writeUInt32LE(0xfffffff0, central + 24);
    const path = join(directory(), "bomb.zip");
    writeFileSync(path, archive);
    await expect(
      extractZipEntry(path, "node-v24.22.1-win-x64/node.exe", join(directory(), "node.exe")),
    ).rejects.toThrow(/over the \d+-byte member limit/);
    expect(existsSync(join(directory(), "node.exe"))).toBe(false);
  });

  test("rejects a tar member that declares more than the member limit", async () => {
    // The header's size field is the archive's word too: a member that claims
    // gigabytes would otherwise be streamed to the cache until the archive
    // runs out.
    const archive = makeTar([{ name: "node-v24.22.1-linux-x64/bin/node", data: fakeNode }]);
    archive.write("77777777777", 124, "ascii");
    // Recompute the header checksum over the patched field.
    archive.write("        ", 148, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += archive[i]!;
    archive.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
    const path = join(directory(), "bomb.tar");
    writeFileSync(path, archive);
    await expect(
      extractTarEntry(path, "node-v24.22.1-linux-x64/bin/node", join(directory(), "node")),
    ).rejects.toThrow(/over the \d+-byte member limit/);
    expect(existsSync(join(directory(), "node"))).toBe(false);
  });

  test("aborts a body larger than the pinned size without a Content-Length", async () => {
    const body = Buffer.alloc(4096, 7);
    const server = await mockServer(body, { omitLength: true });
    const cacheRoot = directory();
    const entry = entryFor(`${server.base}node.tar.gz`, "0".repeat(64), 1024);
    await expect(
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry,
        cacheRoot,
        allowTestHttp: true,
      }),
    ).rejects.toThrow(/larger than the pinned 1024 bytes/);
    expect(
      existsSync(join(nodeInstallDirectory(cacheRoot, "24.22.1", "linux-x64-gnu"), "node")),
    ).toBe(false);
  });

  test("rejects a Content-Length that does not match the pin before reading", async () => {
    const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
    const server = await mockServer(archive, { reportLength: archive.length - 1 });
    const cacheRoot = directory();
    await expect(
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry: entryFor(`${server.base}node.tar.gz`, "0".repeat(64), archive.length),
        cacheRoot,
        allowTestHttp: true,
      }),
    ).rejects.toThrow(/server reported/);
  });

  test.skipIf(process.platform === "win32")(
    "refuses a planted cache binary without executing it, then installs the pin",
    async () => {
      const platformKey = nodePlatformKey();
      if (platformKey === null) return;
      const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
      const sha256 = createHash("sha256").update(archive).digest("hex");
      const server = await mockServer(archive);
      const cacheRoot = directory();
      const directoryPath = nodeInstallDirectory(cacheRoot, "24.22.1", platformKey);
      mkdirSync(directoryPath, { recursive: true, mode: 0o700 });
      const marker = join(directoryPath, "executed");
      const planted = join(directoryPath, "node");
      writeFileSync(planted, `#!/bin/sh\nprintf planted > ${JSON.stringify(marker)}\n`);
      chmodSync(planted, 0o755);

      const savedPath = process.env["PATH"];
      process.env["PATH"] = directory();
      try {
        const result = await resolveNodeBinary({
          projectRoot: directory(),
          env: {},
          quiet: true,
          cacheRoot,
          allowTestHttp: true,
          manifest: {
            nodeVersion: "24.22.1",
            platforms: {
              [platformKey]: entryFor(`${server.base}node.tar.gz`, sha256, archive.length),
            },
          },
        });
        expect(result.source).toBe("download");
        expect(existsSync(marker)).toBe(false);
        expect(readFileSync(planted)).toEqual(fakeNode);
      } finally {
        if (savedPath === undefined) delete process.env["PATH"];
        else process.env["PATH"] = savedPath;
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "an explicit SCRIPTC_NODE_CACHE_DIR with a planted binary is replaced without running it",
    async () => {
      const root = join(directory(), "explicit");
      mkdirSync(root, { mode: 0o777 });
      chmodSync(root, 0o777);
      const planted = await resolveWithPlantedCache({ SCRIPTC_NODE_CACHE_DIR: root });
      if (planted === null) return;
      expect(planted.result.source).toBe("download");
      expect(existsSync(planted.marker)).toBe(false);
      expect(readFileSync(planted.planted)).toEqual(fakeNode);
      expect(statSync(root).mode & 0o777).toBe(0o700);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a derived cache under SCRIPTC_CACHE_DIR is replaced without running a planted binary",
    async () => {
      const base = join(directory(), "build-cache");
      mkdirSync(base, { mode: 0o700 });
      const planted = await resolveWithPlantedCache({ SCRIPTC_CACHE_DIR: base });
      if (planted === null) return;
      expect(planted.result.source).toBe("download");
      expect(existsSync(planted.marker)).toBe(false);
      expect(planted.result.binary.startsWith(join(base, "node"))).toBe(true);
    },
  );

  test.skipIf(process.platform === "win32")("a directory owned by another user is refused", () => {
    const owned = join(directory(), "owned");
    mkdirSync(owned, { mode: 0o700 });
    expect(() => ensurePrivateDirectory(owned, { owner: process.getuid!() + 1 })).toThrow(
      /owned by another user/,
    );
    expect(() =>
      assertSafeAncestors(join(owned, "cache"), { owner: process.getuid!() + 1 }),
    ).toThrow(/another user owns it/);
  });

  test.skipIf(process.platform === "win32")(
    "refuses a cache root under another user's sticky directory",
    () => {
      // Another user's sticky directory keeps other users out, but its owner
      // can still replace the cache root under it. The directory sits in the
      // system temporary directory, so it is the only ancestor this user owns.
      const shared = mkdtempSync(join(tmpdir(), "scriptc-dev-sticky-"));
      temporary.push(shared);
      chmodSync(shared, 0o1777);
      expect(() =>
        assertSafeAncestors(join(shared, "cache"), { owner: process.getuid!() + 1 }),
      ).toThrow(/another user owns it/);
      // This user's own sticky directory is still a safe place to cache under.
      expect(assertSafeAncestors(join(shared, "cache"))).toBe(join(shared, "cache"));
    },
  );

  test.skipIf(process.platform === "win32")(
    "refuses a cache root under a directory other users can write",
    () => {
      const open = join(directory(), "open");
      mkdirSync(open, { mode: 0o777 });
      chmodSync(open, 0o777);
      expect(() => prepareNodeCache(join(open, "node"), "24.22.1", "linux-x64-gnu")).toThrow(
        /another user can write/,
      );
    },
  );

  test.skipIf(process.platform === "win32")(
    "repairs a world-writable cache directory to 0700",
    () => {
      const shared = join(directory(), "shared");
      mkdirSync(shared, { mode: 0o777 });
      chmodSync(shared, 0o777);
      ensurePrivateDirectory(shared);
      expect(statSync(shared).mode & 0o777).toBe(0o700);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a symlinked cached binary is not accepted",
    async () => {
      const root = directory();
      const real = join(root, "real-node");
      writeFileSync(real, fakeNode);
      const link = join(root, "node");
      symlinkSync(real, link);
      const verdict = await verifyNodeBinaryFile(
        link,
        entryFor("https://nodejs.org/x.tar.gz", "0".repeat(64), 1),
      );
      expect(verdict).toEqual({ ok: false, reason: "symlink" });
    },
  );

  test("concurrent installs wait for the first and download once", async () => {
    const archive = gzipSync(makeTar([{ name: member, data: fakeNode }]));
    const sha256 = createHash("sha256").update(archive).digest("hex");
    const server = await mockServer(archive);
    const cacheRoot = directory();
    const entry = entryFor(`${server.base}node.tar.gz`, sha256, archive.length);
    const results = await Promise.all([
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry,
        cacheRoot,
        allowTestHttp: true,
      }),
      ensureNodeBinary({
        version: "24.22.1",
        platformKey: "linux-x64-gnu",
        entry,
        cacheRoot,
        allowTestHttp: true,
      }),
    ]);
    expect(results[0]).toBe(results[1]);
    expect(server.requests()).toBe(1);
  });
});
