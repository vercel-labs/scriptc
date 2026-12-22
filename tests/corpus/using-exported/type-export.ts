import { Resource } from "./resources.ts";

using typeOnly = new Resource("type-only"), unlisted = new Resource("unlisted");
using byValue = new Resource("by-value");

export { type typeOnly, byValue };
export function unlistedName(): string {
  return unlisted.name;
}
