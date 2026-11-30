import { MessageChannel } from "node:worker_threads";

// close(callback) registers Node's one-shot close listener; any other value
// for the argument is ignored and the port still closes.
{
  const { port1, port2 } = new MessageChannel();
  const values = [["number", 5], ["string", "x"], ["object", {}], ["boolean", true], ["null", null]];
  for (const [label, value] of values) {
    try {
      port1.close(value);
      console.log("close", label, "ok");
    } catch (error) {
      console.log("close", label, error.name, error.code);
    }
  }
  console.log("listeners", port1.listenerCount("close"));
  port2.close();
}

{
  const { port1, port2 } = new MessageChannel();
  let calls = 0;
  port1.close(() => {
    calls++;
    console.log("callback", calls);
  });
  port1.on("close", () => console.log("listener"));
  console.log("count", port1.listenerCount("close"));
  port2.close();
}
