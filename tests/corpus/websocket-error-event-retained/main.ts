// @env: SCR_CYCLE_THRESHOLD=1
// A listener that keeps its error event closes a cycle through the event's
// target, the target's listener and the listener's own list. The function
// keeps no root to any of them, so the collector frees the whole graph.
let failures = 0;

async function failAndKeep(): Promise<void> {
  const kept: Event[] = [];
  const ws = new WebSocket("ws://127.0.0.1:1");
  await new Promise<void>(resolve => {
    ws.addEventListener("error", event => {
      kept.push(event);
      resolve();
    });
  });
  failures++;
}

for (let round = 0; round < 24; round++) await failAndKeep();

console.log(failures);
