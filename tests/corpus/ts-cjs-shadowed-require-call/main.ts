function helper(): void {
  function require(name: string): number {
    throw new Error("local " + name);
  }
  try {
    require("fs");
  } catch (e) {
    console.log("caught", (e as Error).message);
  }
}
helper();
console.log("done");
