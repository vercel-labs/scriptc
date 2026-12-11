// Node delivers every named POSIX signal to its listeners with the signal's
// name and number, not only SIGINT/SIGTERM. The bundled declarations admit
// the whole `Signals` family, so this program typechecks without @types/node;
// on Windows the named-signal surface differs, so the delivery half is POSIX
// only (the declarations are still checked above it).
const seen: string[] = [];

if (process.platform !== "win32") {
  const keepAlive = setInterval(() => {}, 1000);
  process.on("SIGHUP", (name: string, number: number) => {
    seen.push(`${name}:${number}`);
  });
  process.on("SIGWINCH", (name: string) => {
    seen.push(name);
  });
  process.on("SIGUSR2", () => {
    seen.push("SIGUSR2");
  });
  setTimeout(() => {
    process.kill(process.pid, "SIGHUP");
    process.kill(process.pid, "SIGWINCH");
    process.kill(process.pid, "SIGUSR2");
  }, 20);
  setTimeout(() => {
    clearInterval(keepAlive);
    console.log(seen.sort().join(","));
  }, 150);
} else {
  console.log("win32");
}
