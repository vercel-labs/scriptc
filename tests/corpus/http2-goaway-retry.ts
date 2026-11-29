// A clean goaway closes the session BEFORE the requests it left queued hear
// their error, and a request on that session is answered on the returned
// stream (Node's requestError), not with a throw: a retry from a stream's
// error handler therefore runs against a closed session and cannot extend
// the drain, so one goaway never spins the event loop.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

function listen(server: http2.Http2Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: http2.Http2Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

// A: the peer takes no stream at all (maxConcurrentStreams 0). The held
// request errors when the goaway arrives; the retry inside its handler is
// answered on its own stream and settles, so the program ends on its own.
{
  const server = http2.createServer();
  server.on("session", (session) => {
    session.on("error", () => {});
    session.settings({ maxConcurrentStreams: 0 });
  });
  server.on("stream", (stream) => {
    stream.respond({ ":status": 200 });
    stream.end("unreachable");
  });
  const port = await listen(server);
  let attempts = 0;
  await new Promise<void>((resolve) => {
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("error", () => {});
    const issue = (retry: boolean): void => {
      attempts++;
      const attempt = attempts;
      const request = client.request({ ":path": `/r${attempt}` });
      if (retry) {
        // the retry is answered on its own stream, never queued into the
        // drain again: the session it runs against is closed and drained
        request.on("error", (error) => {
          const err = error as Error & { code?: string };
          lines.push(`A attempt ${attempt} retry error ${String(err.code)}`);
        });
      } else {
        request.on("error", (error) => {
          const err = error as Error & { code?: string };
          lines.push(`A attempt ${attempt} error ${String(err.code)}`);
          lines.push(`A attempt ${attempt} closed=${client.closed}`);
          try {
            issue(true);
          } catch (thrown) {
            const err2 = thrown as { code?: string };
            lines.push(`A retry threw ${String(err2.code)}`);
          }
        });
      }
      request.on("close", () => lines.push(`A attempt ${attempt} close rst=${request.rstCode}`));
      request.resume();
    };
    client.on("remoteSettings", (settings) => {
      if (settings.maxConcurrentStreams !== 0) return;
      issue(false);
      setTimeout(() => server.close(), 40);
    });
    client.on("close", () => {
      lines.push(`A client closed attempts=${attempts}`);
      client.destroy();
      resolve();
    });
    setTimeout(() => {
      lines.push(`A watchdog attempts=${attempts}`);
      client.destroy();
      resolve();
    }, 1000);
  });
  await close(server);
}

// B: one slot busy and one request held back. The held request is refused;
// the retry inside its error handler is a goaway-session request: the
// session is already closed (where the retry runs) but still alive (the
// first request is open), so it errors with ERR_HTTP2_GOAWAY_SESSION.
{
  const server = http2.createServer();
  server.on("session", (session) => {
    session.on("error", () => {});
    session.settings({ maxConcurrentStreams: 1 });
  });
  server.on("stream", (stream, headers) => {
    const path = String(headers[":path"]);
    lines.push(`B server stream ${path}`);
    stream.on("error", () => {});
    stream.respond({ ":status": 200 });
    stream.write(`body-${path}`);
    if (path === "/one") {
      setTimeout(() => {
        lines.push("B server close()");
        server.close();
      }, 40);
      setTimeout(() => {
        lines.push("B server end /one");
        stream.end();
      }, 80);
    } else {
      stream.end();
    }
  });
  const port = await listen(server);
  await new Promise<void>((resolve) => {
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("error", () => {});
    client.on("remoteSettings", (settings) => {
      if (settings.maxConcurrentStreams !== 1) return;
      const one = client.request({ ":path": "/one" });
      one.on("error", () => {});
      one.on("data", () => {});
      one.on("end", () => lines.push("B client /one end"));
      const two = client.request({ ":path": "/two" });
      two.on("error", (error) => {
        const err = error as Error & { code?: string };
        lines.push(`B client /two error ${String(err.code)} ${err.message}`);
        lines.push(`B client /two closed=${client.closed} destroyed=${client.destroyed}`);
        const retry = client.request({ ":path": "/retry" });
        retry.on("error", (error2) => {
          const err2 = error2 as Error & { code?: string };
          lines.push(`B retry error ${String(err2.code)} ${err2.message}`);
        });
        retry.on("close", () => lines.push(`B retry close rst=${retry.rstCode}`));
        retry.resume();
      });
      two.on("close", () => lines.push(`B client /two close rst=${two.rstCode}`));
    });
    client.on("goaway", (code, last) => lines.push(`B client goaway ${code} last=${last}`));
    client.on("close", () => {
      lines.push("B client closed");
      client.destroy();
      resolve();
    });
    setTimeout(() => {
      lines.push("B watchdog");
      client.destroy();
      resolve();
    }, 1000);
  });
  await close(server);
}

// C: the finding's shape. The app retries a refused stream (its retry
// policy is the REFUSED_STREAM code); the held request is refused at the
// goaway, the retry inside the handler is answered on a closed session, and
// the timer still runs — the drain never extended itself.
{
  const server = http2.createServer();
  server.on("session", (session) => {
    session.on("error", () => {});
    session.settings({ maxConcurrentStreams: 0 });
  });
  server.on("stream", (stream) => {
    stream.respond({ ":status": 200 });
    stream.end("unreachable");
  });
  const port = await listen(server);
  await new Promise<void>((resolve) => {
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("error", () => {});
    let attempts = 0;
    const issue = (): void => {
      attempts++;
      const request = client.request({ ":path": `/c${attempts}` });
      request.on("error", (error) => {
        const err = error as Error & { code?: string };
        // a refused stream is the retryable one; anything else ends the loop
        if (err.code === "ERR_HTTP2_STREAM_ERROR") issue();
      });
    };
    client.on("remoteSettings", (settings) => {
      if (settings.maxConcurrentStreams !== 0) return;
      issue();
      setTimeout(() => server.close(), 40);
    });
    setTimeout(() => {
      lines.push(`C timer fired attempts=${attempts}`);
      client.destroy();
      resolve();
    }, 250);
  });
  await close(server);
}

// D: a session destroyed before any goaway (no stream ever opened) answers
// a request the same way: on the returned stream, never with a throw.
{
  const server = http2.createServer();
  server.on("stream", (stream) => {
    stream.respond({ ":status": 200 });
    stream.end("x");
  });
  const port = await listen(server);
  await new Promise<void>((resolve) => {
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("error", () => {});
    client.on("connect", () => {
      client.destroy();
      setTimeout(() => {
        const late = client.request({ ":path": "/late" });
        late.on("error", (error) => {
          const err = error as Error & { code?: string };
          lines.push(`D late error ${String(err.code)} ${err.message}`);
        });
        late.on("close", () => lines.push(`D late close rst=${late.rstCode}`));
        setTimeout(() => {
          lines.push("D done");
          resolve();
        }, 100);
      }, 20);
    });
  });
  await close(server);
}

for (const line of lines.sort()) console.log(line);
