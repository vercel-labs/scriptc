/* `data:` URL modules.
 *
 * Node decodes the URL a static import names and evaluates what it carries:
 * a JavaScript body (text/javascript, application/javascript) or a JSON
 * document (application/json, with an import attribute). A compiled program
 * has no runtime module loader, so the compiler decodes the URL at build time
 * and serves the source as a VIRTUAL FILE: the load's filesystem shadow
 * answers `readFile` for a path that encodes the URL (`.scriptc-data/<hex>.mjs`
 * or `.json`), and the module joins the program like any other.
 *
 * Nothing else may reach the file system from such a module — a data URL is
 * not a hierarchical base — so its imports are builtins only (refused with
 * Node's ERR_UNSUPPORTED_RESOLVE_REQUEST otherwise).
 */
import { join } from "node:path";

/** What a `data:` URL carries. */
export type DataModule =
  | { kind: "esm"; text: string; url: string }
  | { kind: "json"; text: string; url: string };

/** Node's refusal for a URL that carries no module this build can serve. */
export type DataModuleError = {
  name: "TypeError" | "RangeError";
  code: string;
  message: string;
};

const ESM_TYPES = new Set(["text/javascript", "application/javascript"]);
const JSON_TYPES = new Set(["application/json"]);

function invalidUrl(): DataModuleError {
  return { name: "TypeError", code: "ERR_INVALID_URL", message: "Invalid URL" };
}

function decodeBody(body: string): string | null {
  try {
    return decodeURIComponent(body);
  } catch {
    return null;
  }
}

/** Node's answer for one `data:` specifier: the module it carries, or the
 * error Node raises for it (an invalid URL, a missing import attribute for
 * JSON, an unknown media type). */
export function decodeDataModuleUrl(
  url: string,
  typeAttribute?: string,
): DataModule | DataModuleError {
  if (!url.startsWith("data:")) return invalidUrl();
  const comma = url.indexOf(",");
  if (comma < 0) return invalidUrl();
  const media = url.slice("data:".length, comma);
  const body = url.slice(comma + 1);
  const params = media.split(";").map((part) => part.trim());
  const base64 = params.length > 1 && params[params.length - 1]!.toLowerCase() === "base64";
  const mime = params[0] === undefined ? "" : params[0].toLowerCase();
  let text: string | null;
  if (base64) {
    const encoded = params.slice(1, -1).length === 0 ? body : body;
    if (!/^[A-Za-z0-9+/=\s]*$/.test(encoded)) return invalidUrl();
    try {
      text = Buffer.from(encoded, "base64").toString("utf8");
    } catch {
      return invalidUrl();
    }
    // Node treats a string it cannot decode as an invalid URL, not as a
    // silently truncated body.
    if (
      Buffer.from(text, "utf8").toString("base64").replace(/=+$/, "") !==
      Buffer.from(encoded.replace(/\s/g, ""), "base64").toString("base64").replace(/=+$/, "")
    )
      return invalidUrl();
  } else {
    text = decodeBody(body);
    if (text === null) return invalidUrl();
  }
  if (ESM_TYPES.has(mime)) {
    if (typeAttribute !== undefined && typeAttribute !== "javascript")
      return unknownFormat(mime, url);
    return { kind: "esm", text, url };
  }
  if (JSON_TYPES.has(mime)) {
    if (typeAttribute === undefined)
      return {
        name: "TypeError",
        code: "ERR_IMPORT_ATTRIBUTE_MISSING",
        message: `Module "${url}" needs an import attribute of "type: json"`,
      };
    if (typeAttribute !== "json") return unknownFormat(mime, url);
    return { kind: "json", text, url };
  }
  return unknownFormat(mime, url);
}

function unknownFormat(mime: string, url: string): DataModuleError {
  return {
    name: "RangeError",
    code: "ERR_UNKNOWN_MODULE_FORMAT",
    message: `Unknown module format: ${mime} for URL ${url}`,
  };
}

/** The directory the virtual files live under, beside the importing file. */
export const DATA_MODULE_DIR = ".scriptc-data";

/** The virtual path a decoded module is served at: the URL encoded in the
 * name, so a filesystem shadow can answer it without a pre-scan. */
export function dataModuleVirtualPath(importerDir: string, module: DataModule): string {
  const encoded = Buffer.from(module.url, "utf8").toString("hex");
  return join(
    importerDir,
    DATA_MODULE_DIR,
    `${encoded}.${module.kind === "json" ? "json" : "mjs"}`,
  );
}

/** Every virtual path a data URL may be served at under `importerDir`, the
 * JavaScript one first: resolution knows the URL but not the import
 * attribute, so both kinds are tried against the program. */
export function dataModuleVirtualPaths(importerDir: string, url: string): string[] {
  const encoded = Buffer.from(url, "utf8").toString("hex");
  const base = join(importerDir, DATA_MODULE_DIR, encoded);
  return [`${base}.mjs`, `${base}.json`];
}

/** The data URL a virtual path was built from, or null for any other path. */
export function dataModuleUrlOfVirtualPath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  const at = normalized.lastIndexOf(`/${DATA_MODULE_DIR}/`);
  if (at < 0) return null;
  const name = normalized.slice(at + DATA_MODULE_DIR.length + 2);
  const match = /^([0-9a-f]+)\.(mjs|json)$/.exec(name);
  if (match === null) return null;
  return Buffer.from(match[1]!, "hex").toString("utf8");
}
