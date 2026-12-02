export {};
// A union that holds a Map beside node classes and a unit arm: the guards
// drop the Map and the null, and the narrowed class union still converts
// for destructuring, a compound write and a collection insert. The retag is
// emitted because a non-unit arm is dropped, even beside the unit.
class Node {
  ino: number = 0;
  nlink: number = 0;
}

class FileNode extends Node {
  size: number = 1;
}

class LinkNode extends Node {
  target: string = "link";
}

type Entry = Map<string, Entry> | FileNode | LinkNode | null;

const entries = new Map<string, Entry>();
entries.set("file", new FileNode());
entries.set("link", new LinkNode());
entries.set("dir", new Map<string, Entry>());
entries.set("none", null);

const seen = new Set<Node>();
for (const entry of entries.values()) {
  if (entry instanceof Map) continue;
  if (entry === null) continue;
  const { ino, nlink } = entry;
  entry.nlink += 1;
  seen.add(entry);
  console.log(entry instanceof FileNode ? "file" : "link", ino, nlink, entry.nlink, seen.size);
}
console.log("seen", seen.size);
