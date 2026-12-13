const tag = new WebAssembly.Tag({ parameters: ["externref"] });

function buildCycle(): void {
  const payload: { error?: WebAssembly.Exception } = {};
  payload.error = new WebAssembly.Exception(tag, [payload]);
}

for (let i = 0; i < 64; i++) buildCycle();
console.log("cycles built");
