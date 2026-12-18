// The synchronous and callback fs functions with two path arguments validate
// the paths in argument order, and each check covers both the type and the
// null byte, so a source error comes before a destination error. A null-byte
// destination still throws synchronously: Node validates it before the
// request starts.
const fs = require("node:fs");
const cb = () => {};
const show = (label, fn) => {
  try {
    fn();
    console.log(label, "ok");
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
};
const missing = "/nonexistent-scriptc-two-path-src";

show("copyFileSync src null", () => fs.copyFileSync("a\0b", 42));
show("copyFileSync src bad", () => fs.copyFileSync(42, "a\0b"));
show("copyFileSync dest null", () => fs.copyFileSync(missing, "a\0b"));

show("renameSync src null", () => fs.renameSync("a\0b", 42));
show("renameSync src bad", () => fs.renameSync(42, "a\0b"));
show("renameSync dest null", () => fs.renameSync(missing, "a\0b"));

show("linkSync src null", () => fs.linkSync("a\0b", 42));
show("linkSync src bad", () => fs.linkSync(42, "a\0b"));
show("linkSync dest null", () => fs.linkSync(missing, "a\0b"));

show("symlinkSync src null", () => fs.symlinkSync("a\0b", 42));
show("symlinkSync src bad", () => fs.symlinkSync(42, "a\0b"));
show("symlinkSync dest null", () => fs.symlinkSync(missing, "a\0b"));

show("cpSync src null", () => fs.cpSync("a\0b", 42));
show("cpSync src bad", () => fs.cpSync(42, "a\0b"));
show("cpSync dest null", () => fs.cpSync(missing, "a\0b"));

show("copyFile cb src null", () => fs.copyFile("a\0b", 42, cb));
show("copyFile cb src bad", () => fs.copyFile(42, "a\0b", cb));
show("copyFile cb dest null", () => fs.copyFile(missing, "a\0b", cb));

show("rename cb src null", () => fs.rename("a\0b", 42, cb));
show("rename cb src bad", () => fs.rename(42, "a\0b", cb));
show("rename cb dest null", () => fs.rename(missing, "a\0b", cb));

show("link cb src null", () => fs.link("a\0b", 42, cb));
show("link cb src bad", () => fs.link(42, "a\0b", cb));
show("link cb dest null", () => fs.link(missing, "a\0b", cb));

show("symlink cb src null", () => fs.symlink("a\0b", 42, cb));
show("symlink cb src bad", () => fs.symlink(42, "a\0b", cb));
show("symlink cb dest null", () => fs.symlink(missing, "a\0b", cb));

show("cp cb src null", () => fs.cp("a\0b", 42, cb));
show("cp cb src bad", () => fs.cp(42, "a\0b", cb));
show("cp cb dest null", () => fs.cp(missing, "a\0b", cb));

// A later argument's side effects run before the source's validation, as
// every argument expression is evaluated first.
let effect = 0;
function destWithEffect() {
  effect += 1;
  return Buffer.from("x");
}
show("copyFileSync null src effect", () => fs.copyFileSync("a\0b", destWithEffect()));
console.log("effect copyFileSync", effect);
show("renameSync null src effect", () => fs.renameSync("a\0b", destWithEffect()));
console.log("effect renameSync", effect);
show("copyFile cb null src effect", () => fs.copyFile("a\0b", destWithEffect(), cb));
console.log("effect copyFile cb", effect);
show("rename cb null src effect", () => fs.rename("a\0b", destWithEffect(), cb));
console.log("effect rename cb", effect);
show("copyFileSync bad src effect", () => fs.copyFileSync(42, destWithEffect()));
console.log("effect bad src", effect);

console.log("done");
