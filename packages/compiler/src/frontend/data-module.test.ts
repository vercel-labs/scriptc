/* The data: URL decoder is pinned against Node: the module kind, the decoded
 * body, and the error each malformed or unsupported URL raises. */
import { describe, expect, test } from "vitest";
import {
  dataModuleUrlOfVirtualPath,
  dataModuleVirtualPath,
  decodeDataModuleUrl,
  type DataModule,
} from "./data-module.js";

async function nodeAnswer(
  spec: string,
  withType?: string,
): Promise<{ ok: true; text: string } | { ok: false; name: string; code: string; message: string }> {
  try {
    const ns = (await import(spec)) as { default?: unknown };
    return { ok: true, text: JSON.stringify(ns.default) };
  } catch (error) {
    const e = error as { name: string; code?: string; message: string };
    return { ok: false, name: e.name, code: e.code ?? "", message: e.message };
  }
  void withType;
}

describe("decodeDataModuleUrl", () => {
  test("decodes a JavaScript body the way Node evaluates it", async () => {
    const url = "data:text/javascript,export default 42;";
    const module = decodeDataModuleUrl(url) as DataModule;
    expect(module.kind).toBe("esm");
    expect(module.text).toBe("export default 42;");
    expect(await nodeAnswer(url)).toEqual({ ok: true, text: "42" });
  });

  test("decodes a base64 body", async () => {
    const url = "data:text/javascript;base64,ZXhwb3J0IGRlZmF1bHQgNw==";
    const module = decodeDataModuleUrl(url) as DataModule;
    expect(module.text).toBe("export default 7");
    expect(await nodeAnswer(url)).toEqual({ ok: true, text: "7" });
  });

  test("percent-decodes a body", async () => {
    const url = "data:text/javascript,export%20default%2043;";
    const module = decodeDataModuleUrl(url) as DataModule;
    expect(module.text).toBe("export default 43;");
    expect(await nodeAnswer(url)).toEqual({ ok: true, text: "43" });
  });

  test("JSON needs Node's import attribute", async () => {
    const url = "data:application/json,%7B%22a%22%3A1%7D";
    const module = decodeDataModuleUrl(url);
    expect(module).toMatchObject({ code: "ERR_IMPORT_ATTRIBUTE_MISSING" });
    const node = (await nodeAnswer(url)) as { ok: false; code: string; message: string };
    expect(node.code).toBe("ERR_IMPORT_ATTRIBUTE_MISSING");
    expect((module as { message: string }).message).toBe(node.message);
    const withAttribute = decodeDataModuleUrl(url, "json") as DataModule;
    expect(withAttribute.kind).toBe("json");
    expect(withAttribute.text).toBe('{"a":1}');
  });

  test("an unknown media type carries Node's message", async () => {
    const url = "data:text/plain,hello";
    const module = decodeDataModuleUrl(url) as { code: string; message: string };
    expect(module.code).toBe("ERR_UNKNOWN_MODULE_FORMAT");
    const node = (await nodeAnswer(url)) as { ok: false; code: string; message: string };
    expect(module.message).toBe(node.message);
  });

  test("a URL with no body or an undecodable body is invalid", async () => {
    for (const url of ["data:text/javascript", "data:text/javascript;base64,@@@"]) {
      expect(decodeDataModuleUrl(url)).toMatchObject({ code: "ERR_INVALID_URL" });
      const node = (await nodeAnswer(url)) as { ok: false; code: string; message: string };
      expect(node.code).toBe("ERR_INVALID_URL");
      expect((decodeDataModuleUrl(url) as { message: string }).message).toBe(node.message);
    }
  });

  test("the virtual path round-trips the URL and the kind", () => {
    const url = "data:text/javascript,export default 1;";
    const module = decodeDataModuleUrl(url) as DataModule;
    const path = dataModuleVirtualPath("/project", module);
    expect(path.startsWith("/project/.scriptc-data/")).toBe(true);
    expect(path.endsWith(".mjs")).toBe(true);
    expect(dataModuleUrlOfVirtualPath(path)).toBe(url);
    const json = decodeDataModuleUrl("data:application/json,{}", "json") as DataModule;
    expect(dataModuleVirtualPath("/project", json).endsWith(".json")).toBe(true);
    expect(dataModuleUrlOfVirtualPath("/project/main.mjs")).toBeNull();
  });
});
