import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { API } from "typescript/sync";
import { serverFS } from "typescript/fs";
import { Ts7RpcClient } from "./rpc-client.js";
import {
  registerTs7FileSystem,
  TS7_FILE_SYSTEM_CALLBACKS,
  type Ts7FileSystem,
} from "./rpc-filesystem.js";
import { spawnTs7Wire } from "./rpc-process.js";
import { ts7TestServers, type Ts7TestServer } from "./test-servers.js";
import { Ts7Session, Ts7SessionProject, Ts7SessionSnapshot } from "./session.js";
import { AstNode } from "./ast-node.js";
import { ts7Diagnostic } from "./diagnostic.js";
import { getTextOfNode } from "./node-functions.js";
import { hostTscTsExecutable } from "./checker-backend.js";

const tempRoot = process.platform === "win32" ? tmpdir() : "/tmp";
const protocolPath = (path: string) => path.replaceAll("\\", "/");
const fallback: Ts7FileSystem = {
  readFile: () => undefined,
  fileExists: () => undefined,
  directoryExists: () => undefined,
  realpath: () => undefined,
  getAccessibleEntries: () => undefined,
};

// These tests compare the session with the pinned SDK, which runs TypeScript 7.1. The session runs
// tsc 7.0 and tsc 7.1, whose answers to these cases are the same.
function transport(
  server: Ts7TestServer,
  cwd: string,
  fs: Ts7FileSystem = fallback,
  timing = false,
) {
  const rpc = new Ts7RpcClient(
    spawnTs7Wire(server.executable, [
      "--api",
      "--cwd",
      cwd,
      `--callbacks=${TS7_FILE_SYSTEM_CALLBACKS}`,
      ...(timing ? ["--timing"] : []),
    ]),
  );
  registerTs7FileSystem(rpc, fs, () => server.ts71);
  return rpc;
}

function connect(server: Ts7TestServer, cwd: string, fs: Ts7FileSystem = fallback, timing = false) {
  return new Ts7Session(transport(server, cwd, fs, timing), timing);
}

test("native diagnostic replies stay small for long source lines", () => {
  const dir = mkdtempSync(join(tempRoot, "scriptc-diagnostic-context-"));
  vi.stubEnv("SCRIPTC_CHECKER", "tsc-ts");
  try {
    const file = protocolPath(join(dir, "main.ts"));
    const config = protocolPath(join(dir, "tsconfig.json"));
    writeFileSync(file, `export const answer: number = "wrong"; /*${"x".repeat(16_384)}*/\n`);
    writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: { strict: true, target: "esnext", types: [] },
        files: [file],
      }),
    );
    const server = { name: "tsc-ts", executable: hostTscTsExecutable(), ts71: true };
    const session = connect(server, dir, fallback, true);
    try {
      const project = session.updateSnapshot({ openProjects: [config] }).getProject(config)!;
      expect(project.program.getSemanticDiagnostics(file)).toMatchObject([
        {
          fileName: file,
          pos: 13,
          end: 19,
          code: 2322,
          text: "Type 'string' is not assignable to type 'number'.",
        },
      ]);
      const reply = session
        .getTimingInfo()
        .recentRequests.find(({ method }) => method === "getSemanticDiagnostics");
      expect(reply).toBeDefined();
      // The error is small even when its source line is large. Formatting
      // context must not multiply a bundled line by its diagnostics.
      expect(reply!.bytesReceived).toBeLessThan(4_096);
    } finally {
      session.close();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const server of ts7TestServers())
  test(`owned snapshots preserve SDK options, diagnostics, metadata and default-project lookup (${server.name})`, () => {
    const dir = mkdtempSync(join(tempRoot, "scriptc-session-parity-"));
    const file = protocolPath(join(dir, "main.ts"));
    const config = protocolPath(join(dir, "tsconfig.json"));
    writeFileSync(file, 'export const answer: number = "wrong";\n');
    writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "esnext",
          types: [],
          declaration: true,
          sourceMap: true,
          paths: { "named/*": ["./*", "../*"] },
        },
        files: [file],
      }),
    );
    const session = connect(server, dir, fallback, true);
    const sdk = new API({ cwd: dir });
    try {
      const sdkConfig = sdk.parseConfigFile(config);
      const parsed = session.parseConfigFile(config);
      expect({ options: parsed.options, fileNames: parsed.fileNames }).toEqual({
        options: sdkConfig.options,
        fileNames: sdkConfig.fileNames,
      });
      const snapshot = session.updateSnapshot({ openProjects: [config], openFiles: [file] });
      const oracle = sdk.createSnapshot({ openProjects: [config], openFiles: [file] });
      expect(snapshot).toBeInstanceOf(Ts7SessionSnapshot);
      const project = snapshot.getProject(config)!;
      const expected = oracle.getConfiguredProject(config)!;
      expect(project).toBeInstanceOf(Ts7SessionProject);
      expect(project.program.getCompilerOptions()).toEqual(expected.program.getCompilerOptions());
      expect(project.rootFiles).toEqual(expected.parsedCommandLine.fileNames);
      expect(snapshot.getDefaultProjectForFile(file)).toBe(project);
      expect(snapshot.getProject(protocolPath(join(dir, "./tsconfig.json")))).toBe(project);
      const names = project.program.getSourceFileNames();
      const expectedNames = expected.program.getSourceFileNames();
      // Each server reads its own bundled lib files, and their set differs
      // between 7.0 and the 7.1 oracle (which splits some esnext libs into
      // es2026 ones). Sources outside the standard library must still match.
      const isLib = (name: string) => /\/lib\.[^/]*\.d\.ts$/.test(name);
      expect(names.filter((name) => !isLib(name))).toEqual(
        expectedNames.filter((name) => !isLib(name)),
      );
      for (const lib of ["lib.es5.d.ts", "lib.esnext.d.ts"])
        expect(
          names.some((name) => name.endsWith(`/${lib}`)),
          lib,
        ).toBe(true);
      const source = project.program.getSourceFile(file)!;
      expect(source).toBeInstanceOf(AstNode);
      expect(source.text).toBe(expected.program.getSourceFile(file)!.text);
      const metadata = project.program.getSourceFileMetadata(file)!;
      expect(metadata).toEqual(expected.program.getSourceFileMetadata(file));
      expect(project.program.getSourceFileMetadata(file)).toBe(metadata);
      const missing = protocolPath(join(dir, "missing.ts"));
      expect(project.program.getSourceFile(missing)).toBeUndefined();
      const sourceRequests = session.getTimingInfo().totals.requestCount;
      expect(project.program.getSourceFile(file)).toBe(source);
      expect(project.program.getSourceFile({ uri: pathToFileURL(join(dir, "main.ts")).href })).toBe(
        source,
      );
      expect(project.program.getSourceFile(missing)).toBeUndefined();
      expect(session.getTimingInfo().totals.requestCount).toBe(sourceRequests);
      expect(project.program.getSourceFileMetadata(missing)).toBeUndefined();
      const before = session.getTimingInfo().totals.requestCount;
      expect(project.program.getSourceFileMetadata(missing)).toBeUndefined();
      expect(session.getTimingInfo().totals.requestCount).toBe(before);
      // Each server reads its own bundled lib files, whose contents and
      // positions differ from the oracle's, so diagnostics located in them
      // are left out of both sides.
      const own = <T extends { fileName?: string | undefined }>(list: T[]) =>
        list.filter((item) => !/\/lib\.[^/]*\.d\.ts$/.test(item.fileName ?? ""));
      for (const name of [
        "getSyntacticDiagnostics",
        "getBindDiagnostics",
        "getSemanticDiagnostics",
        "getSuggestionDiagnostics",
        "getDeclarationDiagnostics",
      ] as const) {
        // scriptc's diagnostics have every member set (ts7Diagnostic); the SDK's leave absent ones out.
        expect(own(project.program[name](file)), name).toEqual(
          own(expected.program[name](file).map(ts7Diagnostic)),
        );
        expect(own(project.program[name]()), name).toEqual(
          own(expected.program[name]().map(ts7Diagnostic)),
        );
      }
      for (const name of [
        "getProgramDiagnostics",
        "getGlobalDiagnostics",
        "getConfigFileParsingDiagnostics",
      ] as const)
        expect(project.program[name](), name).toEqual(expected.program[name]());
      const library = project.program
        .getSourceFileNames()
        .find((name) => name.endsWith("lib.esnext.d.ts"))!;
      expect(library).toBeDefined();
      expect(
        project.program.isSourceFileDefaultLibrary(project.program.getSourceFile(library)!),
      ).toBe(true);
      expect(project.program.isSourceFileFromExternalLibrary(source)).toBe(false);
      snapshot.dispose();
      expect(snapshot.isDisposed()).toBe(true);
      expect(() => snapshot.getProjects()).toThrow("disposed");
      expect(() => project.program.getSourceFileNames()).toThrow("disposed");
    } finally {
      session.close();
      sdk.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

for (const server of ts7TestServers())
  test(`virtual updates share active ASTs and refetch after releasing their baseline (${server.name})`, () => {
    const dir = mkdtempSync(join(tempRoot, "scriptc-session-updates-"));
    const a = protocolPath(join(dir, "a.json")),
      b = protocolPath(join(dir, "b.json"));
    const changed = protocolPath(join(dir, "changed.ts")),
      stable = protocolPath(join(dir, "stable.ts"));
    let content = "export const value = 1;";
    let option = "esnext";
    const readFile = (file: string) => {
      if (file === a || file === b)
        return JSON.stringify({
          compilerOptions: { strict: true, target: option, types: [] },
          files: [changed, stable],
        });
      if (file === changed) return content;
      if (file === stable) return "export const stable = true;";
      return undefined;
    };
    const fileExists = (file: string) =>
      [a, b, changed, stable].includes(file) ? true : undefined;
    const overlay: Ts7FileSystem = { ...fallback, readFile, fileExists };
    const session = connect(server, dir, overlay, true);
    // The pinned API's filesystem callbacks are all required, and it names
    // the filesystem server's fallbacks differently: a path it does not know
    // is the operating system's, and a write or stat it never receives
    // reports the file as synthetic or does nothing.
    const sdk = new API({
      cwd: dir,
      fs: {
        readFile: (file) => readFile(file) ?? serverFS.useOS,
        fileExists: (file) => fileExists(file) ?? serverFS.useOS,
        directoryExists: serverFS.useOS,
        getAccessibleEntries: serverFS.useOS,
        realpath: serverFS.identity,
        stat: serverFS.fakeStat,
        writeFile: serverFS.noop,
        removeFile: serverFS.noop,
      },
    });
    try {
      const first = session.updateSnapshot({ openProjects: [a, b] });
      const oracleFirst = sdk.createSnapshot({ openProjects: [a, b] });
      const oracleStable = oracleFirst.getConfiguredProject(a)!.program.getSourceFile(stable)!;
      const old = first.getProject(a)!.program.getSourceFile(changed)!;
      const retained = first.getProject(a)!.program.getSourceFile(stable)!;
      expect(first.getProject(b)!.program.getSourceFile(changed)).toBe(old);
      content = 'export const value: number = "wrong";';
      const second = session.updateSnapshot({ fileChanges: { changed: [changed] } });
      const oracleSecond = oracleFirst.update({ fileNotifications: { changed: [changed] } });
      const next = second.getProject(a)!.program.getSourceFile(changed)!;
      expect(next).not.toBe(old);
      expect(old.text).toContain("= 1");
      expect(next.text).toBe(content);
      expect(
        second
          .getProject(a)!
          .program.getSemanticDiagnostics(changed)
          .map((d) => d.code),
      ).toEqual([2322]);
      expect(first.getProject(a)!.program.getSemanticDiagnostics(changed)).toEqual([]);
      expect(second.getProject(a)!.program.getSourceFile(stable)).toBe(retained);
      first.dispose();
      second.dispose();
      const before = session.getTimingInfo().totals.sourceFilesFetched;
      const third = session.updateSnapshot();
      const oracleThird = oracleSecond.update({});
      const refreshed = third.getProject(a)!.program.getSourceFile(stable)!;
      expect(refreshed.text).toBe(retained.text);
      expect(session.getTimingInfo().totals.sourceFilesFetched).toBe(before + 1);
      option = "es2020";
      const fourth = session.updateSnapshot({ fileChanges: { changed: [a, b] } });
      // The session asks the server to bring every program up to date after
      // each update, so the oracle does the same.
      const oracleFourth = oracleThird.update({
        fileNotifications: { changed: [a, b] },
        ensurePrograms: true,
      });
      const reparsed = fourth.getProject(a)!.program.getSourceFile(stable)!;
      expect(reparsed === refreshed).toBe(
        oracleFourth.getConfiguredProject(a)!.program.getSourceFile(stable) === oracleStable,
      );
      expect(fourth.getProject(a)!.compilerOptions.target).toBe(
        oracleFourth.getConfiguredProject(a)!.parsedCommandLine.options.target,
      );
      expect(fourth.getProject(a)!.compilerOptions.target).not.toBe(
        third.getProject(a)!.compilerOptions.target,
      );
      expect(oracleThird.getConfiguredProject(a)!.program.getSourceFile(stable)).toBe(oracleStable);
      oracleFirst.dispose();
      oracleSecond.dispose();
      const closed = session.updateSnapshot({ closeProjects: [b] });
      expect(closed.getProject(b)).toBeUndefined();
      expect(closed.getProject(a)).toBeDefined();
      session.close();
      expect(third.isDisposed() && fourth.isDisposed() && closed.isDisposed()).toBe(true);
      expect(session.cache.size).toBe(0);
      expect(() => session.updateSnapshot()).toThrow("closed");
      expect(() => session.parseConfigFile(a)).toThrow("closed");
      expect(() => session.getTimingInfo()).toThrow("closed");
    } finally {
      session.close();
      sdk.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

for (const server of ts7TestServers())
  test(`transport failure during close seals every snapshot and clears retained ASTs (${server.name})`, () => {
    const dir = mkdtempSync(join(tempRoot, "scriptc-session-close-"));
    const file = protocolPath(join(dir, "main.ts"));
    const config = protocolPath(join(dir, "tsconfig.json"));
    writeFileSync(file, "export const answer = 42;");
    writeFileSync(
      config,
      JSON.stringify({ compilerOptions: { strict: true, types: [] }, files: [file] }),
    );
    const rpc = transport(server, dir);
    const session = new Ts7Session(rpc);
    try {
      const first = session.updateSnapshot({ openProjects: [config] });
      const project = first.getProject(config)!;
      const source = project.program.getSourceFile(file)!;
      const type = project.checker.getTypeAtPosition(file, source.text!.indexOf("answer"))!;
      const second = session.updateSnapshot();
      const secondProject = second.getProject(config)!;
      expect(secondProject.program.getSourceFile(file)).toBe(source);
      const third = session.updateSnapshot();
      expect(session.cache.size).toBe(1);
      rpc.close();
      expect(() => session.close()).toThrow("closed");
      for (const snapshot of [first, second, third]) {
        expect(snapshot.isDisposed()).toBe(true);
        expect(() => snapshot.getProjects()).toThrow("closed");
        expect(() => snapshot.dispose()).not.toThrow();
      }
      expect(() => secondProject.checker.getNumberType()).toThrow("disposed");
      expect(() => secondProject.program.getSourceFile(file)).toThrow("closed");
      expect(() => type.getRegularType()).toThrow("disposed");
      expect(session.cache.size).toBe(0);
      expect(() => session.close()).not.toThrow();
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

for (const server of ts7TestServers())
  test(`a released latest snapshot cannot lend stale ASTs to the same project (${server.name})`, () => {
    const dir = mkdtempSync(join(tempRoot, "scriptc-session-released-"));
    const file = protocolPath(join(dir, "main.ts"));
    const config = protocolPath(join(dir, "tsconfig.json"));
    let source = "export const value = 1;";
    const overlay: Ts7FileSystem = {
      ...fallback,
      readFile: (path) =>
        path === file
          ? source
          : path === config
            ? JSON.stringify({ compilerOptions: { noLib: true, types: [] }, files: [file] })
            : null,
      fileExists: (path) => path === file || path === config,
    };
    const session = connect(server, dir, overlay);
    try {
      const first = session.updateSnapshot({ openProjects: [config] });
      const old = first.getProject(config)!.program.getSourceFile(file)!;
      first.dispose();
      source = 'export const replacement = "new";';
      const second = session.updateSnapshot({ fileChanges: { changed: [file] } });
      const current = second.getProject(config)!.program.getSourceFile(file)!;
      expect(current.text).toBe(source);
      expect(current).not.toBe(old);
      expect(old.text).toBe("export const value = 1;");
      second.dispose();
      const deleted = session.updateSnapshot({ fileChanges: { deleted: [file] } });
      deleted.dispose();
      source = "export const third = true;";
      const third = session.updateSnapshot({ fileChanges: { created: [file] } });
      expect(third.getProject(config)!.program.getSourceFile(file)!.text).toBe(source);
      expect(getTextOfNode(old.statements.nodes[0]!)).toBe("export const value = 1;");
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
