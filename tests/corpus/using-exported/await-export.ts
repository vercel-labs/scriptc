import { Resource } from "./resources.ts";

await using held = new Resource("await-held"), dropped = new Resource("await-dropped");

export { held };
export function droppedName(): string {
  return dropped.name;
}
