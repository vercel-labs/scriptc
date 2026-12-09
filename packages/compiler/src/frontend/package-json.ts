/** package.json reading shared by the module resolvers.
 *
 * Node skips a leading UTF-8 BOM before parsing, and a document that is not a
 * JSON object is not a manifest. Parsed fields keep the type the document
 * gave them: a field of the wrong type is ignored, never coerced. */

/** The document's fields, or null when it does not parse as a JSON object. */
export function parsePackageJson(text: string): Record<string, unknown> | null {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The field as a string when the document holds one, else undefined. */
export function packageJsonString(
  fields: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = fields[key];
  return typeof value === "string" ? value : undefined;
}
