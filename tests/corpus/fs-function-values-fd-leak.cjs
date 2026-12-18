// A stored fs.readFileSync called with a path and 'utf8' must close the
// descriptor it opened on every call: the string reads skip the Buffer, but
// they still own the descriptor the path open returned. The row reads a file
// repeatedly and compares the process's open-descriptor count before and
// after (no other descriptor is opened in between).
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const readFileSync = fs.readFileSync;
const dir = fs.mkdtempSync(join(tmpdir(), "scr-fnval-fd-"));
const file = join(dir, "data.txt");
fs.writeFileSync(file, "hello");

const fdDir = fs.existsSync("/proc/self/fd") ? "/proc/self/fd" : "/dev/fd";
const openDescriptors = () => fs.readdirSync(fdDir).length;

const before = openDescriptors();
const texts = [];
for (let i = 0; i < 32; i++) texts.push(readFileSync(file, "utf8"));
const after = openDescriptors();

console.log("reads", texts.length, texts.every((text) => text === "hello"));
console.log("fds opened", after - before);
fs.rmSync(dir, { recursive: true });
