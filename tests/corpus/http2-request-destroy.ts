// Http2ServerRequest.destroy([error]): the request ends, reports 'close'
// with destroyed=true and the message still incomplete, and an error given
// to destroy() reaches the 'error' listeners before 'close' (Node's order).
// Only the destroy sequence is printed; whatever the session reports when
// the peer goes away during teardown is not part of this row.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

async function run(label: string, mode: string): Promise<string[]> {
  const got: string[] = [];
  let open = true;
  await new Promise<void>((done) => {
    const server = http2.createServer((req, res) => {
      void res;
      req.on("aborted", () => {
        if (open) got.push(`${label} aborted`);
      });
      req.on("error", (e) => {
        if (open) got.push(`${label} error ${e.message}`);
      });
      req.on("close", () => {
        if (!open) return;
        got.push(`${label} close destroyed=${req.destroyed} aborted=${req.aborted} complete=${req.complete}`);
        open = false;
        setTimeout(() => {
          client.destroy();
          server.close(() => done());
        }, 50);
      });
      req.resume();
      if (mode === "plain") req.destroy();
      else req.destroy(new Error("boom"));
      got.push(`${label} destroy destroyed=${req.destroyed}`);
    });
    server.on("session", (s) => s.on("error", () => {}));
    let client: http2.ClientHttp2Session;
    server.listen(0, "127.0.0.1", () => {
      client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      client.on("error", () => {});
      const req = client.request({ ":path": "/x", ":method": "POST" });
      req.on("error", () => {});
      req.resume();
      req.write("body-bytes");
    });
  });
  return got;
}

const out = [...(await run("plain", "plain")), ...(await run("error", "error"))];
for (const line of out.sort()) console.log(line);
