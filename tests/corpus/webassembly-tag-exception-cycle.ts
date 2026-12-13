const tag = new WebAssembly.Tag({ parameters: ["externref"] });

function buildCycle(): void {
  const payload: { error?: WebAssembly.Exception } = {};
  payload.error = new WebAssembly.Exception(tag, [payload]);
}

for (let i = 0; i < 64; i++) buildCycle();
console.log("cycles built");

const none = new WebAssembly.Tag({ parameters: [] });

function replaceStack(): void {
  const exception = new WebAssembly.Exception(none, [], { traceStack: true });
  const graph: { self?: unknown; error?: unknown } = {};
  graph.self = graph;
  graph.error = exception;
  exception.stack = graph as unknown as string;
  exception.stack = { replacement: true } as unknown as string;
  const list: unknown[] = [exception];
  list.push(list);
  exception.stack = list as unknown as string;
  exception.stack = { replacement: list.length } as unknown as string;
}

for (let i = 0; i < 64; i++) replaceStack();
console.log("stacks replaced");
