import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { CheckerFacade, constituentTypes } from "./checker.js";
import { Ts7RpcClient } from "./rpc-client.js";
import { registerTs7FileSystem, TS7_FILE_SYSTEM_CALLBACKS } from "./rpc-filesystem.js";
import { spawnTs7Wire } from "./rpc-process.js";
import { ts7Executable } from "./rpc-api.js";
import { ts7TestServers, type Ts7TestServer } from "./test-servers.js";
import { Ts7Session } from "./session.js";
import { SemanticChecker } from "./semantic-checker.js";
import { SemanticSnapshot, symbolNameOf } from "./semantic-model.js";
import { SignatureKind, SymbolFlags, SyntaxKind, TypeFlags } from "./enums.js";
import { createProgram, Ts7Host } from "./program-adapter.js";
import type { AstNode } from "./ast-node.js";
import type { Identifier, SourceFile } from "./ast-types.js";

const tempRoot = process.platform === "win32" ? tmpdir() : "/tmp";
const protocolPath = (path: string) => path.replaceAll("\\", "/");

/** The default checker (tsc-ts) and tsc 7.1, which both speak the 7.1
 * protocol; SCRIPTC_CHECKER=tsgo makes the default checker tsc 7.1 itself. */
const servers: Ts7TestServer[] = [
  { name: "tsc-ts", executable: ts7Executable(), ts71: true },
  ...ts7TestServers().filter((server) => server.ts71),
].filter(
  (server, index, list) =>
    list.findIndex((other) => other.executable === server.executable) === index,
);

function connect(server: Ts7TestServer, files: Record<string, string>) {
  const dir = mkdtempSync(join(tempRoot, "scriptc-checker-lifetime-"));
  const paths = new Map(
    Object.entries(files).map(([name, text]) => [protocolPath(join(dir, name)), text]),
  );
  const rpc = new Ts7RpcClient(
    spawnTs7Wire(server.executable, [
      "--api",
      "--cwd",
      dir,
      `--callbacks=${TS7_FILE_SYSTEM_CALLBACKS}`,
    ]),
  );
  registerTs7FileSystem(
    rpc,
    {
      readFile: (path) => paths.get(path),
      fileExists: (path) => (paths.has(path) ? true : undefined),
      directoryExists: () => undefined,
      realpath: () => undefined,
      getAccessibleEntries: () => undefined,
    },
    () => server.ts71,
  );
  const session = new Ts7Session(rpc);
  return {
    session,
    rpc,
    paths,
    path: (name: string) => protocolPath(join(dir, name)),
    close: () => {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function declaration(root: SourceFile, name: string): AstNode {
  for (const statement of root.statements.nodes) {
    if (statement.name?.text === name) return statement;
    for (const node of statement.declarationList?.declarations?.nodes ?? [])
      if (node.name?.text === name) return node;
  }
  throw new Error(`Missing declaration ${name}`);
}

const config = JSON.stringify({
  compilerOptions: { strict: true, target: "esnext", types: [] },
  files: ["main.ts"],
});

for (const server of servers)
  test(`unchanged AST identities receive independent semantic answers after a dependency update (${server.name})`, () => {
    const h = connect(server, {
      "tsconfig.json": config,
      "main.ts": 'import { value } from "./dependency.js"; export const result = value;',
      "dependency.ts": "export const value: number = 1;",
    });
    try {
      const first = h.session.updateSnapshot({ openProjects: [h.path("tsconfig.json")] });
      const oldProject = first.getProjects()[0]!;
      const root = oldProject.program.getSourceFile(h.path("main.ts"))!;
      const name = declaration(root, "result").name!;
      const old = new CheckerFacade(oldProject.checker, { project: oldProject.checker.project });
      const oldType = old.getTypeAtLocation(name);
      const oldSymbol = old.getSymbolAtLocation(name)!;
      expect(old.typeToString(oldType)).toBe("number");
      expect(oldSymbol.valueDeclaration).toBe(declaration(root, "result"));

      h.paths.set(h.path("dependency.ts"), 'export const value: string = "changed";');
      const second = h.session.updateSnapshot({
        fileChanges: { changed: [h.path("dependency.ts")] },
      });
      const newProject = second.getProjects()[0]!;
      const nextRoot = newProject.program.getSourceFile(h.path("main.ts"))!;
      expect(nextRoot).toBe(root);
      expect(declaration(nextRoot, "result").name).toBe(name);
      const next = new CheckerFacade(newProject.checker, { project: newProject.checker.project });
      const newType = next.getTypeAtLocation(name);
      expect(next.typeToString(newType)).toBe("string");
      expect(newType).not.toBe(oldType);
      expect(next.getSymbolAtLocation(name)).not.toBe(oldSymbol);
      expect(old.typeToString(old.getTypeAtLocation(name))).toBe("number");
      first.dispose();
      expect(() => old.getTypeAtLocation(name)).toThrow("disposed");
      expect(next.getTypeAtLocation(name)).toBe(newType);
      expect(next.typeToString(newType)).toBe("string");
      second.dispose();
      expect(() => next.getTypeAtLocation(name)).toThrow("disposed");
    } finally {
      h.close();
    }
  });

for (const server of servers)
  test(`project-local type handles never alias across simultaneous checker caches (${server.name})`, () => {
    const h = connect(server, {
      "first.json": config,
      "second.json": config,
      "main.ts": "export type Choice = string | number; export const value = 42;",
    });
    try {
      const snapshot = h.session.updateSnapshot({
        openProjects: [h.path("first.json"), h.path("second.json")],
      });
      const first = snapshot.getProject(h.path("first.json"))!;
      const second = snapshot.getProject(h.path("second.json"))!;
      const root = first.program.getSourceFile(h.path("main.ts"))!;
      expect(second.program.getSourceFile(h.path("main.ts"))).toBe(root);
      const a = new CheckerFacade(first.checker, { project: first.checker.project });
      const b = new CheckerFacade(second.checker, { project: second.checker.project });
      const name = declaration(root, "value").name!;
      const firstType = a.getTypeAtLocation(name);
      const secondType = b.getTypeAtLocation(name);
      expect(firstType.project).not.toBe(secondType.project);
      expect(firstType).not.toBe(secondType);
      expect(a.typeToString(firstType)).toBe(b.typeToString(secondType));
      const alias = declaration(root, "Choice").type!;
      const firstArms = constituentTypes(a.getTypeFromTypeNode(alias));
      const secondArms = constituentTypes(b.getTypeFromTypeNode(alias));
      expect(firstArms).not.toBe(secondArms);
      expect(firstArms.map((arm) => a.typeToString(arm))).toEqual(
        secondArms.map((arm) => b.typeToString(arm)),
      );
      first.checker.project.dispose();
      expect(() => a.getTypeAtLocation(name)).toThrow("disposed");
      expect(b.getTypeAtLocation(name)).toBe(secondType);
      expect(b.getTypeFromTypeNode(alias).getTypes()).toBe(secondArms);
    } finally {
      h.close();
    }
  });

for (const server of servers)
  test(`all public query and prefetch entry points reject a disposed facade before returning cached or local answers (${server.name})`, () => {
    const h = connect(server, {
      "tsconfig.json": config,
      "main.ts": "export const value = 42; export function fn(v: number): number { return v; }",
    });
    try {
      const snapshot = h.session.updateSnapshot({ openProjects: [h.path("tsconfig.json")] });
      const project = snapshot.getProjects()[0]!;
      const root = project.program.getSourceFile(h.path("main.ts"))!;
      const facade = new CheckerFacade(project.checker, { project: project.checker.project });
      const name = declaration(root, "value").name!;
      const fn = declaration(root, "fn");
      const type = facade.getTypeAtLocation(name);
      const symbol = facade.getSymbolAtLocation(name)!;
      const signature = facade.getSignatureFromDeclaration(fn)!;
      const never = project.checker.getNeverType();
      facade.getUnknownType();
      facade.typeToString(type);
      facade.prefetchSourceFile(root);
      const calls: Record<string, () => unknown> = {
        getCallSignatures: () => facade.getCallSignatures(type),
        getConstructSignatures: () => facade.getConstructSignatures(type),
        getSignaturesOfType: () => facade.getSignaturesOfType(type, SignatureKind.Call),
        resolveName: () => facade.resolveName("value", SymbolFlags.Value, name),
        getResolvedSymbol: () => facade.getResolvedSymbol(name as Identifier),
        getAnyType: () => facade.getAnyType(),
        getNeverType: () => facade.getNeverType(),
        getBigIntType: () => facade.getBigIntType(),
        getPropertyOfType: () => facade.getPropertyOfType(type, "missing"),
        prefetchSourceFile: () => facade.prefetchSourceFile(root),
        prefetchSourceFileStructures: () => facade.prefetchSourceFileStructures([]),
        prefetchRoots: () => facade.prefetchRoots([]),
        prefetchSymbolRoots: () => facade.prefetchSymbolRoots([]),
        prefetchSymbolNodesExact: () => facade.prefetchSymbolNodesExact([]),
        prefetchSymbolsAtExact: () => facade.prefetchSymbolsAtExact([]),
        prefetchCollectionTypes: () => facade.prefetchCollectionTypes([]),
        prefetchClassCollection: () => facade.prefetchClassCollection([], []),
        prefetchTypeQueries: () => facade.prefetchTypeQueries([]),
        getTypeAtLocation: () => facade.getTypeAtLocation(name),
        getSymbolAtLocation: () => facade.getSymbolAtLocation(name),
        getTypeOfSymbol: () => facade.getTypeOfSymbol(symbol),
        prefetchMemberTypes: () => facade.prefetchMemberTypes([symbol], 0),
        getAliasedSymbol: () => facade.getAliasedSymbol(symbol),
        getDeclaredTypeOfSymbol: () => facade.getDeclaredTypeOfSymbol(symbol),
        getContextualType: () => facade.getContextualType(name),
        getTypeFromTypeNode: () => facade.getTypeFromTypeNode(fn.type!),
        getShorthandAssignmentValueSymbol: () => facade.getShorthandAssignmentValueSymbol(name),
        getResolvedSignature: () => facade.getResolvedSignature(name),
        getSignatureFromDeclaration: () => facade.getSignatureFromDeclaration(fn),
        getReturnTypeOfSignature: () => facade.getReturnTypeOfSignature(signature),
        getTypePredicateOfSignature: () => facade.getTypePredicateOfSignature(signature),
        getBaseTypeOfLiteralType: () => facade.getBaseTypeOfLiteralType(type),
        getConstantValue: () => facade.getConstantValue(name),
        getNonNullableType: () => facade.getNonNullableType(type),
        getPropertiesOfType: () => facade.getPropertiesOfType(type),
        getBaseTypes: () => facade.getBaseTypes(type),
        isNeverType: () => facade.isNeverType(never),
        isTypeAssignableTo: () => facade.isTypeAssignableTo(type, type),
        getIndexInfosOfType: () => facade.getIndexInfosOfType(type),
        getTypeArguments: () => facade.getTypeArguments(type),
        isArrayType: () => facade.isArrayType(type),
        isTupleType: () => facade.isTupleType(type),
        isArrayLikeType: () => facade.isArrayLikeType(type),
        typeToString: () => facade.typeToString(type),
        getTypeOfSymbolAtLocation: () => facade.getTypeOfSymbolAtLocation(symbol, name),
        getUnknownType: () => facade.getUnknownType(),
        getStringType: () => facade.getStringType(),
        getNumberType: () => facade.getNumberType(),
        getBooleanType: () => facade.getBooleanType(),
        getAwaitedType: () => facade.getAwaitedType(type),
      };
      const before = h.rpc.timing().requests;
      facade.dispose();
      facade.dispose();
      for (const [name, call] of Object.entries(calls))
        expect(call, name).toThrow("checker facade is disposed");
      expect(h.rpc.timing().requests).toBe(before);
      expect(project.checker.typeToString(type)).toBe("42");
    } finally {
      h.close();
    }
  });

for (const server of servers)
  test(`session shutdown invalidates every retained facade without explicit program disposal (${server.name})`, () => {
    const h = connect(server, { "tsconfig.json": config, "main.ts": "export const value = 1;" });
    try {
      const snapshot = h.session.updateSnapshot({ openProjects: [h.path("tsconfig.json")] });
      const project = snapshot.getProjects()[0]!;
      const facade = new CheckerFacade(project.checker);
      const name = declaration(project.program.getSourceFile(h.path("main.ts"))!, "value").name!;
      facade.getTypeAtLocation(name);
      facade.getNumberType();
      h.session.close();
      expect(() => facade.getTypeAtLocation(name)).toThrow("disposed");
      expect(() => facade.getNumberType()).toThrow("disposed");
      expect(() => new CheckerFacade(project.checker)).toThrow("disposed");
    } finally {
      h.close();
    }
  });

test("program disposal and host close seal cached source and checker access", () => {
  const dir = mkdtempSync(join(tempRoot, "scriptc-program-lifetime-"));
  const host = new Ts7Host({ cwd: dir });
  const file = join(dir, "main.ts");
  host.addVirtualFile(file, "export const value = 1;");
  try {
    const first = createProgram([file], { types: [] }, host);
    const firstFiles = first.getSourceFiles();
    const firstChecker = first.getTypeChecker();
    firstChecker.getNumberType();
    first.dispose();
    first.dispose();
    expect(() => first.getSourceFiles()).toThrow("disposed");
    expect(() => first.getTypeChecker()).toThrow("disposed");
    expect(() => firstChecker.getNumberType()).toThrow("disposed");
    expect(firstFiles.some((source) => source.fileName === protocolPath(file))).toBe(true);
    const next = createProgram([file], { types: [] }, host);
    const nextChecker = next.getTypeChecker();
    next.getSourceFiles();
    nextChecker.getNumberType();
    host.close();
    expect(() => next.getSourceFiles()).toThrow("closed");
    expect(() => next.getTypeChecker()).toThrow("closed");
    expect(() => nextChecker.getNumberType()).toThrow("disposed");
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("negative assignability answers remain independent in both directions", () => {
  const requests: { source?: number; target?: number }[] = [];
  const snapshot = new SemanticSnapshot(1, {
    text: (method, payload) => {
      expect(method).toBe("isTypeAssignableTo");
      const query = JSON.parse(payload) as { source: number; target: number };
      requests.push(query);
      return JSON.stringify(query.source === 1 && query.target === 2);
    },
    // Object replies are read as bytes; they carry the same JSON.
    binary(method, payload) {
      return Buffer.from(this.text(method, payload), "utf8");
    },
  });
  const project = snapshot.addProject("project", () => undefined);
  const facade = new CheckerFacade(new SemanticChecker(project));
  const a = project.type({ id: 1, flags: TypeFlags.NumberLiteral, value: 1 });
  const b = project.type({ id: 2, flags: TypeFlags.Number });
  for (let repeat = 0; repeat < 3; repeat++) {
    expect(facade.isTypeAssignableTo(a, b)).toBe(true);
    expect(facade.isTypeAssignableTo(b, a)).toBe(false);
    expect(facade.isTypeAssignableTo(a, a)).toBe(true);
  }
  expect(requests).toHaveLength(2);
  snapshot.dispose();
  expect(() => facade.isTypeAssignableTo(a, a)).toThrow("disposed");
  expect(() => facade.isTypeAssignableTo(b, a)).toThrow("disposed");
  expect(requests).toHaveLength(2);
});

test("property lookup caches hits and misses by type and name within each project", () => {
  const requests: string[] = [];
  let fail = true;
  const snapshot = new SemanticSnapshot(1, {
    text: (method, payload) => {
      expect(method).toBe("getPropertyOfType");
      const query = JSON.parse(payload) as { project: string; type: number; name: string };
      requests.push(`${query.project}:${query.type}:${query.name}`);
      if (query.name === "retry" && fail) {
        fail = false;
        throw new Error("transient failure");
      }
      if (query.name === "missing") return "null";
      return JSON.stringify({
        id: query.type * 10 + (query.project === "first" ? 1 : 2),
        project: query.project,
        name: query.name,
        flags: 4,
        checkFlags: 0,
      });
    },
    // Object replies are read as bytes; they carry the same JSON.
    binary(method, payload) {
      return Buffer.from(this.text(method, payload), "utf8");
    },
  });
  const first = snapshot.addProject("first", () => undefined);
  const second = snapshot.addProject("second", () => undefined);
  const a = new CheckerFacade(new SemanticChecker(first));
  const b = new CheckerFacade(new SemanticChecker(second));
  const firstType = first.type({ id: 1, flags: TypeFlags.Object });
  const otherType = first.type({ id: 2, flags: TypeFlags.Object });
  const secondType = second.type({ id: 1, flags: TypeFlags.Object });
  const symbol = a.getPropertyOfType(firstType, "value");
  for (let repeat = 0; repeat < 3; repeat++) {
    expect(a.getPropertyOfType(firstType, "value")).toBe(symbol);
    expect(a.getPropertyOfType(firstType, "missing")).toBeUndefined();
    expect(a.getPropertyOfType(otherType, "value")).not.toBe(symbol);
    expect(b.getPropertyOfType(secondType, "value")).not.toBe(symbol);
  }
  expect(requests).toEqual(["first:1:value", "first:1:missing", "first:2:value", "second:1:value"]);
  expect(() => a.getPropertyOfType(firstType, "retry")).toThrow("transient failure");
  expect(a.getPropertyOfType(firstType, "retry")).toBeDefined();
  a.getPropertyOfType(firstType, "retry");
  expect(requests.slice(4)).toEqual(["first:1:retry", "first:1:retry"]);
  first.dispose();
  expect(() => a.getPropertyOfType(firstType, "value")).toThrow("disposed");
  expect(() => a.getPropertyOfType(firstType, "missing")).toThrow("disposed");
  expect(b.getPropertyOfType(secondType, "value")).toBeDefined();
  snapshot.dispose();
});

test("immediate alias and module export answers are memoized per project", () => {
  const requests: string[] = [];
  const snapshot = new SemanticSnapshot(1, {
    text: (method, payload) => {
      const query = JSON.parse(payload) as { project: string; symbol: number };
      requests.push(`${method}:${query.project}:${query.symbol}`);
      if (method === "getImmediateAliasedSymbol" && query.symbol === 2) return "null";
      if (method === "getExportsOfModule")
        return JSON.stringify([
          { id: 20, project: query.project, name: "member", flags: 4, checkFlags: 0 },
        ]);
      return JSON.stringify({
        id: query.symbol + 10,
        project: query.project,
        name: "target",
        flags: 4,
        checkFlags: 0,
      });
    },
    // Object replies are read as bytes; they carry the same JSON.
    binary(method, payload) {
      return Buffer.from(this.text(method, payload), "utf8");
    },
  });
  const project = snapshot.addProject("project", () => undefined);
  const facade = new CheckerFacade(new SemanticChecker(project));
  const alias = snapshot.symbol({
    id: 1,
    project: "project",
    name: "alias",
    flags: 4,
    checkFlags: 0,
  });
  const end = snapshot.symbol({ id: 2, project: "project", name: "end", flags: 4, checkFlags: 0 });
  const module = snapshot.symbol({
    id: 3,
    project: "project",
    name: "module",
    flags: 4,
    checkFlags: 0,
  });
  const target = facade.getImmediateAliasedSymbol(alias);
  expect(facade.getImmediateAliasedSymbol(alias)).toBe(target);
  expect(facade.getImmediateAliasedSymbol(end)).toBeUndefined();
  expect(facade.getImmediateAliasedSymbol(end)).toBeUndefined();
  const exports = facade.getExportsOfModule(module);
  expect(facade.getExportsOfModule(module)).toBe(exports);
  expect(requests).toEqual([
    "getImmediateAliasedSymbol:project:1",
    "getImmediateAliasedSymbol:project:2",
    "getExportsOfModule:project:3",
  ]);
  snapshot.dispose();
  expect(() => facade.getImmediateAliasedSymbol(alias)).toThrow("disposed");
});

for (const server of servers)
  test(`dependency edits invalidate positive and negative property answers (${server.name})`, () => {
    const h = connect(server, {
      "tsconfig.json": config,
      "main.ts": 'import { value } from "./dependency.js"; export const result = value;',
      "dependency.ts": "export const value = { before: 1 };",
    });
    try {
      const first = h.session.updateSnapshot({ openProjects: [h.path("tsconfig.json")] });
      const project = first.getProjects()[0]!;
      const root = project.program.getSourceFile(h.path("main.ts"))!;
      const old = new CheckerFacade(project.checker);
      const type = old.getTypeAtLocation(declaration(root, "result").name!);
      expect(old.getPropertyOfType(type, "before")).toBeDefined();
      expect(old.getPropertyOfType(type, "after")).toBeUndefined();
      h.paths.set(h.path("dependency.ts"), "export const value = { after: 2 };");
      const second = h.session.updateSnapshot({
        fileChanges: { changed: [h.path("dependency.ts")] },
      });
      const nextProject = second.getProjects()[0]!;
      const nextRoot = nextProject.program.getSourceFile(h.path("main.ts"))!;
      expect(nextRoot).toBe(root);
      const next = new CheckerFacade(nextProject.checker);
      const nextType = next.getTypeAtLocation(declaration(nextRoot, "result").name!);
      expect(next.getPropertyOfType(nextType, "before")).toBeUndefined();
      expect(next.getPropertyOfType(nextType, "after")).toBeDefined();
      expect(old.getPropertyOfType(type, "before")).toBeDefined();
      expect(old.getPropertyOfType(type, "after")).toBeUndefined();
    } finally {
      h.close();
    }
  });

test("member type batches are bounded, reuse warm entries, and isolate absent or panicking fields", () => {
  const calls: number[][] = [];
  const snapshot = new SemanticSnapshot(1, {
    text: (method, payload) => {
      if (method === "getAnyType") return JSON.stringify({ id: 1000, flags: TypeFlags.Any });
      expect(method).toBe("getTypesOfSymbols");
      const ids = (JSON.parse(payload) as { symbols: number[] }).symbols;
      calls.push(ids);
      if (ids.includes(7)) throw new Error("checker panic");
      return JSON.stringify(ids.map((id) => (id === 11 ? null : { id, flags: TypeFlags.Number })));
    },
    // Object replies are read as bytes; they carry the same JSON.
    binary(method, payload) {
      return Buffer.from(this.text(method, payload), "utf8");
    },
  });
  const project = snapshot.addProject("members", () => undefined);
  const facade = new CheckerFacade(new SemanticChecker(project));
  const symbols = Array.from({ length: 40 }, (_, index) =>
    snapshot.symbol({
      id: index + 1,
      project: "members",
      name: `field${index}`,
      flags: 4,
      checkFlags: 0,
    }),
  );
  facade.getTypeOfSymbol(symbols[0]!);
  facade.prefetchMemberTypes(symbols, 0);
  expect(calls[1]).toEqual(symbols.slice(1, 32).map((symbol) => symbol.id));
  expect(calls.every((ids) => ids.length <= 32 && ids.every((id) => id <= 32))).toBe(true);
  const before = calls.length;
  facade.prefetchMemberTypes(symbols, 0);
  for (const symbol of symbols.slice(0, 32)) {
    expect(facade.getTypeOfSymbol(symbol).flags).toBe(
      symbol.id === 7 || symbol.id === 11 ? TypeFlags.Any : TypeFlags.Number,
    );
  }
  expect(calls).toHaveLength(before);
  facade.prefetchMemberTypes(symbols, 32);
  expect(calls.at(-1)).toEqual(symbols.slice(32).map((symbol) => symbol.id));
  snapshot.dispose();
  expect(() => facade.prefetchMemberTypes(symbols, 0)).toThrow("disposed");
});

test("a server without getResolvedSignatures resolves the calls of a type query first, in order", () => {
  for (const batches of [false, true]) {
    const requests: string[] = [];
    const snapshot = new SemanticSnapshot(1, {
      text: (method, payload) => {
        const query = JSON.parse(payload) as { location?: string; locations?: string[] };
        requests.push(`${method} ${query.location ?? query.locations!.join(" ")}`.trimEnd());
        if (method === "getResolvedSignatures") {
          if (!batches)
            throw new Error('api: invalid request: unknown API method "getResolvedSignatures"');
          return JSON.stringify(query.locations!.map((_, index) => ({ id: index + 1, flags: 0 })));
        }
        if (method === "getResolvedSignature")
          return JSON.stringify({ id: Number.parseInt(query.location!, 10), flags: 0 });
        expect(method).toBe("getTypeAtLocations");
        return JSON.stringify(query.locations!.map(() => ({ id: 14, flags: TypeFlags.Number })));
      },
      // Object replies are read as bytes; they carry the same JSON.
      binary(method, payload) {
        return Buffer.from(this.text(method, payload), "utf8");
      },
    });
    const project = snapshot.addProject("project", () => undefined);
    const facade = new CheckerFacade(new SemanticChecker(project));
    const node = (index: number, kind: SyntaxKind) =>
      ({ id: `${index}.${kind}`, kind }) as unknown as AstNode;
    // `outer(argument, inner())`, in source order.
    const outer = node(1, SyntaxKind.CallExpression);
    const argument = node(2, SyntaxKind.Identifier);
    const inner = node(3, SyntaxKind.CallExpression);
    facade.prefetchTypeQueries([outer, argument, inner]);
    facade.prefetchTypeQueries([outer, argument, inner]);
    const types = `getTypeAtLocations ${outer.id} ${argument.id} ${inner.id}`;
    expect(requests).toEqual(
      batches
        ? ["getResolvedSignatures", types]
        : [
            "getResolvedSignatures",
            `getResolvedSignature ${outer.id}`,
            `getResolvedSignature ${inner.id}`,
            types,
          ],
    );
    // The signatures resolved before the types answer the later queries.
    const before = requests.length;
    expect(facade.getResolvedSignature(inner)!.id).toBe(3);
    expect(requests.length - before).toBe(batches ? 1 : 0);
    snapshot.dispose();
  }
});

for (const server of servers)
  test(`a generic call in a call's argument resolves as in source order after a type sweep (${server.name})`, () => {
    const h = connect(server, {
      "tsconfig.json": config,
      "main.ts": [
        "interface Catalogue { models: string[] }",
        "function has<T extends Catalogue>(entry: T | undefined, want: string): boolean {",
        "  return entry !== undefined && entry.models.length > want.length;",
        "}",
        "declare function show(...data: any[]): void;",
        'show(has(undefined, "alpha"));',
      ].join("\n"),
    });
    try {
      const snapshot = h.session.updateSnapshot({ openProjects: [h.path("tsconfig.json")] });
      const project = snapshot.getProjects()[0]!;
      const root = project.program.getSourceFile(h.path("main.ts"))!;
      const facade = new CheckerFacade(project.checker, { project: project.checker.project });
      const outer = root.statements.nodes[3]!.expression!;
      const inner = outer.arguments!.nodes[0]!;
      // The sweep asks the outer call's type before the inner call's.
      facade.prefetchSourceFile(root);
      expect(facade.typeToString(facade.getTypeAtLocation(outer))).toBe("void");
      const [entry] = facade.getResolvedSignature(inner)!.getParameters();
      // T is its constraint: `undefined` gives it no candidate that satisfies `T extends Catalogue`.
      expect(facade.typeToString(facade.getTypeOfSymbol(entry!))).toBe("Catalogue | undefined");
    } finally {
      h.close();
    }
  });

for (const server of servers)
  test(`answers read from a declaration are the checker's (${server.name})`, () => {
    const shapes = [
      "{ a: number }",
      "{ a?: string; 'b-c': number; 1: boolean }",
      "{ length: number }",
      "{ length: number; [index: number]: string }",
      "{ [key: string]: number }",
      "{ [key: `x${string}`]: number; a: string }",
      "{ (): void }",
      "{ (): void; a: number }",
      "{ new (): Date }",
      "{ new (a: number): Date; (): string }",
      "{ method(a: number): void; get got(): string }",
      "{ [Symbol.iterator](): Iterator<number> }",
      "{}",
      "() => void",
      "new () => Date",
      "<T>(value: T) => T[]",
      "(() => void) | undefined",
      "(() => void) | null | { a: number }",
      "{ a: number } | { b: string }",
      "(() => void) & { a: number }",
      "Pick<{ a: number; b: string }, 'a'>",
      "Record<string, number>",
      "Record<'a' | 'length', number>",
      "Partial<{ (): void; a: number }>",
      "number[]",
      "readonly string[]",
      "[number, string]",
      "Array<() => void>",
      "Own",
      "Map<string, number>",
      "Promise<void>",
      "string",
      "object",
    ];
    const values = [
      "{ a: 1, 'b': 2, 3: 4 }",
      "{ length: 1 }",
      "{ ...{ length: 1, a: 2 } }",
      "{ ['len' + 'gth']: 1 }",
      "{ method() {}, get got() { return 1 } }",
      "() => 1",
      "function () {}",
      "class { static made = 1 }",
      "generic<string>",
      "[1, 'two']",
      "Object.assign(() => 1, { a: 1 })",
    ];
    // Declarations a JavaScript file adds members to later, or that construct.
    const script = [
      "const object = { a: 1, length: 2 };",
      "const assigned = {};",
      "assigned.later = 1;",
      "function Made() { this.a = 1; }",
      "const expando = () => 1;",
      "expando.extra = 2;",
      "const withMethod = { method() {} };",
      "const jsMethod = withMethod.method;",
    ];
    const h = connect(server, {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, target: "esnext", types: [], allowJs: true },
        files: ["main.ts", "script.js"],
      }),
      "main.ts": [
        "interface Own { a: number; (): void; new (): Date }",
        "function generic<T>(value: T): { (): T } { return () => value }",
        "namespace generic { export const a = 1 }",
        "enum Choice { A, B }",
        "declare const methods: { method(a: number): void };",
        "const signatureMethod = methods.method;",
        "const declaredMethod = { method() {} }.method;",
        "const expando = () => 1;",
        "expando.extra = 2;",
        "export {};",
        ...shapes.map((shape, i) => `declare const shape${i}: ${shape};`),
        ...values.map((value, i) => `const value${i} = ${value};`),
      ].join("\n"),
      "script.js": script.join("\n"),
    });
    try {
      const snapshot = h.session.updateSnapshot({ openProjects: [h.path("tsconfig.json")] });
      const project = snapshot.getProjects()[0]!;
      const root = project.program.getSourceFile(h.path("main.ts"))!;
      const js = project.program.getSourceFile(h.path("script.js"))!;
      const raw = project.checker;
      const names = [
        ...[
          ...shapes.map((_, i) => `shape${i}`),
          ...values.map((_, i) => `value${i}`),
          "Own",
          "generic",
          "Choice",
          "signatureMethod",
          "declaredMethod",
          "expando",
        ].map((name) => ({ file: root, name })),
        ...["object", "assigned", "Made", "expando", "withMethod", "jsMethod"].map((name) => ({
          file: js,
          name,
        })),
      ];
      // Constituents once loaded give answers of their own, so each type is
      // asked before and after.
      for (const loaded of [false, true]) {
        const facade = new CheckerFacade(raw);
        for (const { file, name } of names) {
          const type = facade.getTypeAtLocation(declaration(file, name).name!);
          if (loaded && (type.flags & TypeFlags.UnionOrIntersection) !== 0) type.getTypes();
          const answers = (checker: CheckerFacade | typeof raw) => ({
            file: file.fileName,
            name,
            call: checker.getSignaturesOfType(type, SignatureKind.Call).length,
            construct: checker.getSignaturesOfType(type, SignatureKind.Construct).length,
            properties: checker.getPropertiesOfType(type).map((symbol) => symbolNameOf(symbol)),
            indexes: checker.getIndexInfosOfType(type).length,
            array: checker.isArrayType(type),
            arrayLike: checker.isArrayLikeType(type),
          });
          expect(answers(facade)).toEqual(answers(raw));
        }
      }
      snapshot.dispose();
    } finally {
      h.close();
    }
  });
