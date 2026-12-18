// A typed FormData: the methods lower through the class's checked-dynamic
// handle, an appended File comes back as a File with its name and contents,
// and set() replaces the first value and drops the rest.

const form = new FormData();
form.append("name", "value");
form.append("name", "second");
form.set("name", "replaced");
console.log(form.getAll("name").length, form.get("name"));
form.append("file", new File(["abc"], "a.txt", { type: "text/plain" }));
const entry = form.get("file");
console.log(entry instanceof File, (entry as File).name, (entry as File).size);
console.log(form instanceof FormData, typeof FormData);
form.delete("name");
console.log(form.has("name"), form.getAll("name").length);

// A File appended or set without a filename stays the very File the program
// passed: the entry keeps its identity and its lastModified. A File given a
// new filename becomes a new File, and a Blob becomes a File.
const original = new File(["abc"], "a.txt", { type: "text/plain", lastModified: 1234567890 });
const kept = new FormData();
kept.append("file", original);
const keptEntry = kept.get("file") as File;
console.log(keptEntry === original, keptEntry.name, keptEntry.lastModified, keptEntry.type);
kept.set("set", original);
console.log(kept.get("set") === original);
kept.append("renamed", original, "b.txt");
const renamed = kept.get("renamed") as File;
console.log(renamed === original, renamed.name, renamed.lastModified !== 1234567890);
const blob = new Blob(["abc"], { type: "text/plain" });
kept.append("blob", blob);
const fromBlob = kept.get("blob") as File;
console.log(fromBlob === blob, fromBlob instanceof File, fromBlob.name, fromBlob.size);
