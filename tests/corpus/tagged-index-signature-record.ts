/* A pure index-signature record in a union with another record is a tagged
 * shape: its struct starts with the record header and shape word. A dynamic
 * key read through its checked view materializes it. */
type Point = { x: number };
type Bag = { [key: string]: string };

const key: string = "label";
const missing: string = "absent";
const value: Point | Bag = { label: "kept" };

function read(v: unknown): void {
  const bag = v as Record<string, unknown>;
  console.log("read", bag[key]);
  console.log("missing", bag[missing]);
}

read(value);
