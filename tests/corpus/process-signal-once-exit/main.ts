// A once signal listener a program leaves registered at exit is released by
// the runtime's exit cleanup: the sanitized lane's runtime RC audit sees
// nothing live at exit, as Node frees the listener with the process.
const seen: string[] = [];
process.once("SIGINT", () => {
  seen.push("int");
});
process.once("SIGTERM", () => {
  seen.push("term");
});
console.log("registered", seen.length);
// once listeners left registered at exit
