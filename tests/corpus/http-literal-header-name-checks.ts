// Header names written as object-literal keys reach Node's own checks at the
// call that takes them: an invalid HTTP token (a NUL, a space, an empty name)
// throws ERR_INVALID_HTTP_TOKEN from setHeader, writeHead, addTrailers and a
// client request's construction, with the label each call uses. Valid names
// and array values are unchanged, the array-valued request header marker is
// not forgeable through a NUL name, and an h2 field name follows the same
// token rule. Every value of a rejected header object still evaluates, as
// Node evaluates the whole object literal before it checks anything.
import * as http from "node:http";
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

interface Destroyable {
  destroy(): void;
}

function threw(label: string, error: unknown): void {
  const failure = error as NodeJS.ErrnoException;
  console.log(label, "threw", failure.name, failure.code, failure.message);
}

function attempt(label: string, run: () => void): boolean {
  try {
    run();
    console.log(label, "accepted");
    return true;
  } catch (error) {
    threw(label, error);
    return false;
  }
}

// A call that should have thrown but did not leaves an open request or
// stream behind; close it so the failure is a diff, not a hang.
function attemptRequest(label: string, run: () => Destroyable): boolean {
  try {
    run().destroy();
    console.log(label, "accepted");
    return true;
  } catch (error) {
    threw(label, error);
    return false;
  }
}

// The compatibility h2 response checks a name through setHeader; a raw
// stream checks it when it encodes the field list.
let h2Done: (() => void) | null = null;

const server = http.createServer((incoming, outgoing) => {
  console.log(
    "request",
    incoming.url,
    (incoming.headersDistinct["x-req-one"] ?? ["-"]).join("|"),
    (incoming.headersDistinct["x-req-arr"] ?? ["-"]).join("|"),
  );
  attempt("setHeader nul", () => outgoing.setHeader("x-nul\u0000name", "v"));
  attempt("setHeader space", () => outgoing.setHeader("bad name", "v"));
  attempt("setHeader empty", () => outgoing.setHeader("", "v"));
  attempt("addTrailers nul", () => outgoing.addTrailers({ "X-Trailer\u0000Nul": "v" }));
  attempt("addTrailers space", () => outgoing.addTrailers({ "Bad Trailer": "v" }));
  attempt("writeHead nul", () => outgoing.writeHead(200, { "X-Head\u0000Nul": "v" }));
  outgoing.setHeader("X-Array", ["a", "b"]);
  outgoing.setHeader("X-One", ["solo"]);
  outgoing.setHeader("X-Plain", "yes");
  console.log(
    "stored",
    JSON.stringify(outgoing.getHeader("x-array")),
    JSON.stringify(outgoing.getHeader("x-one")),
    JSON.stringify(outgoing.getHeader("x-plain")),
  );
  outgoing.end("ok");
});

function h2Checks(done: () => void): void {
  const h2server = http2.createServer();
  h2server.on("stream", (stream) => {
    attempt("h2 respond nul", () => stream.respond({ ":status": 200, "x-resp\u0000nul": "v" }));
    attempt("h2 respond space", () => stream.respond({ ":status": 200, "x resp": "v" }));
    stream.respond({ ":status": 200, "x-h2": "ok" });
    stream.end("h2");
  });
  h2server.listen(0, "127.0.0.1", () => {
    const port = (h2server.address() as AddressInfo).port;
    const session = http2.connect("http://127.0.0.1:" + port);
    session.on("error", (error: NodeJS.ErrnoException) => console.log("h2 session error", error.code));
    attemptRequest("h2 request nul", () => session.request({ ":path": "/", "x-h2\u0000nul": "v" }));
    attemptRequest("h2 request space", () => session.request({ ":path": "/", "x h2": "v" }));
    const stream = session.request({ ":path": "/", "X-H2-Ok": "1" });
    stream.on("response", (headers) =>
      console.log("h2 response", headers[":status"], JSON.stringify(headers["x-h2"] ?? null)),
    );
    stream.resume();
    stream.on("end", () => {
      session.close();
      h2server.close(done);
    });
    stream.end();
  });
}

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  attemptRequest("request nul name", () =>
    http.request({ host: "127.0.0.1", port, headers: { "x-nul\u0000name": "v" } }),
  );
  // A leading NUL is the request-header array marker in the lowered pairs;
  // it must not read as a marked (valid) name.
  attemptRequest("request leading nul", () =>
    http.request({ host: "127.0.0.1", port, headers: { "\u0000x-marker": "v" } }),
  );
  attemptRequest("request nul array", () =>
    http.request({ host: "127.0.0.1", port, headers: { "x-arr\u0000name": ["a", "b"] } }),
  );
  attemptRequest("request space name", () =>
    http.request({ host: "127.0.0.1", port, headers: { "bad name": "v" } }),
  );
  // An empty name's array mark would itself be the marker's name; it must
  // still report the empty name.
  attemptRequest("request empty scalar name", () =>
    http.request({ host: "127.0.0.1", port, headers: { "": "v" } }),
  );
  attemptRequest("request empty array name", () =>
    http.request({ host: "127.0.0.1", port, headers: { "": ["a", "b"] } }),
  );
  // Entries are checked in property order, as Node's setHeader loop does:
  // the earlier entry's bad value reports before the later NUL name.
  attemptRequest("request error order", () =>
    http.request({
      host: "127.0.0.1",
      port,
      headers: { "x-bad": "line\nbreak", "x-nul\u0000name": "v" },
    }),
  );
  let effects = 0;
  attemptRequest("request nul side effects", () =>
    http.request({
      host: "127.0.0.1",
      port,
      headers: {
        "x-first": (effects += 1, "v"),
        "x-nul\u0000name": (effects += 1, "v"),
        "x-after": (effects += 1, "w"),
      },
    }),
  );
  console.log("side effects", effects);
  const request = http.request(
    { host: "127.0.0.1", port, headers: { "X-Req-One": ["solo"], "X-Req-Arr": ["a", "b"] } },
    (response) => {
      console.log(
        "response",
        response.statusCode,
        JSON.stringify(response.headers["x-array"] ?? null),
        JSON.stringify(response.headers["x-one"] ?? null),
        JSON.stringify(response.headers["x-plain"] ?? null),
      );
      response.resume();
      response.on("end", () => {
        server.close(() => {
          if (h2Done !== null) h2Done();
        });
      });
    },
  );
  request.on("error", (error) => console.log("request error", (error as NodeJS.ErrnoException).code));
  request.end();
});

h2Done = () => h2Checks(() => console.log("done"));
