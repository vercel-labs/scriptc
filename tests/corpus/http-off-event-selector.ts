// IncomingMessage.off/removeListener and ServerResponse.off/removeListener
// evaluate their event argument before the removal, as Node does: the
// selector runs (in source order) even though the event it names is known
// from its type, a throw there stops the call with the listener still
// registered, and the surviving listener still fires.
import { createServer, request } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

function selector(label: string): "data" {
  console.log(`selector ${label}`);
  return "data";
}

function failingSelector(label: string): "data" {
  console.log(`failing selector ${label}`);
  throw new Error(`no ${label} event`);
}

function namedEvent<T extends "close" | "data" | "finish">(label: string, event: T): T {
  console.log(`selector ${label}`);
  return event;
}

function orderReceiver(req: IncomingMessage, label: string): IncomingMessage {
  console.log(`receiver ${label}`);
  return req;
}

function orderSelector(label: string): "data" {
  console.log(`selector ${label}`);
  return "data";
}

function orderListener(label: string): (chunk: Buffer) => void {
  console.log(`listener ${label}`);
  return (chunk: Buffer): void => {
    console.log(`order listener ran ${label} ${chunk.length}`);
  };
}

// A binding read as the event selector is still evaluated by Node before the
// removal. A forward-captured const is empty here, so the read throws the
// catchable ReferenceError and the listener stays registered. The event's
// static literal type is why the lowering still knows which removal to emit.
function removeBeforeEventDeclaration(
  req: IncomingMessage,
  listener: (chunk: Buffer) => void,
): void {
  const remove = (): void => {
    req.off(event, listener);
  };
  try {
    remove();
    console.log("unreachable: the selector read returned");
  } catch (err) {
    console.log(`tdz: ${(err as Error).name}: ${(err as Error).message}`);
  }
  const event = "data";
  console.log(`declared ${event}`);
}

// A binding that is initialized already: the removal still evaluates the read
// (a no-op) and removes the listener.
function removeWithBoundEvent(req: IncomingMessage): void {
  const event = "data";
  const bound = (chunk: Buffer): void => {
    console.log(`bound listener ran ${chunk.length}`);
  };
  req.on("data", bound);
  req.off(event, bound);
  console.log("bound selector removal done");
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  // Node evaluates the receiver, then the event, then the listener.
  orderReceiver(req, "order").off(orderSelector("order"), orderListener("order"));
  removeBeforeEventDeclaration(req, () => console.log("tdz listener ran"));
  removeWithBoundEvent(req);
  const dropped = (chunk: Buffer): void => {
    console.log("dropped req listener ran", chunk.length);
  };
  req.on("data", dropped);
  req.off(selector("req"), dropped);

  // A selector that throws stops the removal before it happens: the
  // listener it would have removed keeps firing.
  let keptRan = false;
  const kept = (chunk: Buffer): void => {
    if (keptRan) return;
    keptRan = true;
    console.log("kept req listener ran");
  };
  req.on("data", kept);
  try {
    req.removeListener(failingSelector("req"), kept);
    console.log("unreachable: removal returned");
  } catch (err) {
    console.log(`selector threw: ${(err as Error).message}`);
  }

  let body = "";
  req.on("data", (chunk: Buffer) => {
    body += chunk.toString("utf8");
  });
  req.on("end", () => {
    console.log(`req body: ${body}`);
    const resDropped = (): void => {
      console.log("dropped res listener ran");
    };
    res.on("finish", resDropped);
    res.removeListener(namedEvent("res", "finish"), resDropped);
    res.on("finish", () => console.log("res finish survivor"));
    res.on("close", () => console.log("res close survivor"));
    res.end("ok");
  });
});

const onListening = (): void => {
  const port = server.address().port;
  const req = request({ port, path: "/", method: "POST" }, (res: IncomingMessage) => {
    let body = "";
    res.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    res.on("end", () => {
      console.log(`client body: ${body}`);
      server.close(() => console.log("server closed"));
    });
  });
  req.end("payload");
};

server.listen(0, onListening);
