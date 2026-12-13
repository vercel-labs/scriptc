import * as http2 from "node:http2";

const client: string[] = [];
const server: string[] = [];

function report(name: string, run: () => unknown): void {
  try {
    server.push(`${name} -> ${String(run())}`);
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    server.push(`${name} ${failure.name} ${failure.code} ${failure.message}`);
  }
}

const h2server = http2.createServer((req, res) => {
  const events: string[] = [];
  res.on("prefinish", () => events.push("prefinish"));
  res.once("prefinish", () => events.push("prefinish once"));
  res.on("close", () => {
    events.push("close");
    server.push(`events ${JSON.stringify(events)}`);
  });

  report("continue", () => res.writeContinue());
  report("early hints", () => res.writeEarlyHints({ link: "</s.css>; rel=preload", "x-e": "1" }));
  report("information", () => res.writeInformation(102, { "x-i": "2" }));
  report("information 101", () => res.writeInformation(101));
  report("information 99", () => res.writeInformation(99));
  report("information 199.5", () => res.writeInformation(199.5));
  report("early hints no link", () => res.writeEarlyHints({ "x-n": "3" }));
  report("early hints bad link", () => res.writeEarlyHints({ link: "nope" }));
  report("early hints bad name", () => res.writeEarlyHints({ link: "</a>", "bad name": "x" }));

  const dynamic: any = res;
  const mutating: any = {
    "x-a": {
      toString: () => {
        delete mutating["x-b"];
        return "1";
      },
    },
    "x-b": "2",
    "x-c": "3",
  };
  report("mutating information", () => dynamic.writeInformation(102, mutating));
  const mutatingHints: any = {
    link: "</h>",
    "x-e": {
      toString: () => {
        delete mutatingHints["x-f"];
        return "5";
      },
    },
    "x-f": "6",
  };
  report("mutating hints", () => dynamic.writeEarlyHints(mutatingHints));
  const defineProperty: any = Object.defineProperty;
  const hidden: any = { "x-visible": "1" };
  defineProperty(hidden, "x-secret", { value: "leaked", enumerable: false });
  report("hidden information", () => dynamic.writeInformation(102, hidden));
  const hiddenHints: any = { link: "</h2>" };
  defineProperty(hiddenHints, "x-secret", { value: "leaked", enumerable: false });
  report("hidden hints", () => dynamic.writeEarlyHints(hiddenHints));
  report("array information", () =>
    dynamic.writeInformation(102, {
      "set-cookie": ["a=1", "b=2"],
      "x-multi": ["v1", "v2"],
      "x-empty": [],
      cookie: ["c=1", "d=2"],
    }),
  );
  report("array hints", () =>
    dynamic.writeEarlyHints({
      link: "</arr>",
      "set-cookie": ["h=1", "i=2"],
      "x-multi": ["h1", "h2"],
      "x-empty": [],
      cookie: ["e=1", "f=2"],
    }),
  );
  report("information single value array", () =>
    dynamic.writeInformation(102, { "content-type": ["a", "b"] }),
  );
  report("information single value one", () =>
    dynamic.writeInformation(102, { "content-type": ["only"] }),
  );
  report("hints single value array", () =>
    dynamic.writeEarlyHints({ link: "</svx>", "content-type": ["a", "b"] }),
  );
  const live: any = [
    {
      toString: () => {
        live[1] = "updated";
        live.push("appended");
        return "first";
      },
    },
    "old",
  ];
  report("live array information", () => dynamic.writeInformation(102, { "x-live": live }));
  report("information connection", () => dynamic.writeInformation(102, { connection: "close" }));
  report("information te", () => dynamic.writeInformation(102, { te: "gzip" }));
  report("information te trailers", () => dynamic.writeInformation(102, { te: "trailers" }));
  report("information 100.5", () => res.writeInformation(100.5));
  report("information NaN", () => res.writeInformation(NaN));
  report("information 101.5", () => res.writeInformation(101.5));
  report("hints empty link undefined other", () =>
    dynamic.writeEarlyHints({ link: [], other: undefined }),
  );
  report("dynamic information 99 bad headers", () => dynamic.writeInformation(99, "bad"));
  report("dynamic information bad name", () => dynamic.writeInformation(102, { "bad name": "x" }));
  report("dynamic hints empty link bad name", () =>
    dynamic.writeEarlyHints({ link: [], "bad name": "x" }),
  );

  res.writeHead(200);
  report("after head continue", () => res.writeContinue());
  report("after head early hints", () => res.writeEarlyHints({ link: "</after>" }));
  report("after head information", () => res.writeInformation(102));
  report("after head dynamic bad headers", () => dynamic.writeInformation(102, "bad"));
  report("after head bad name", () => res.writeEarlyHints({ link: "</after>", "bad name": "x" }));
  report("after head NaN", () => res.writeInformation(NaN));
  report("after head 101.5", () => res.writeInformation(101.5));
  report("after head connection", () => dynamic.writeInformation(102, { connection: "close" }));

  report("dynamic continue", () => dynamic.writeContinue());
  report("dynamic information", () => dynamic.writeInformation(102, { "x-d": 4 }));
  report("dynamic processing", () => dynamic.writeProcessing());
  report("dynamic hints empty link array", () => dynamic.writeEarlyHints({ link: [] }));
  report("dynamic hints null link", () => dynamic.writeEarlyHints({ link: null }));

  res.end("ok");
});

const closedServer = http2.createServer((req, res) => {
  res.on("close", () => {
    report("closed continue", () => res.writeContinue());
    report("closed information", () => res.writeInformation(102));
    report("closed early hints", () => res.writeEarlyHints({ link: "</a>" }));
    report("closed status 99", () => res.writeInformation(99));
    report("closed information bad name", () => res.writeInformation(102, { "bad name": "x" }));
  });
  res.destroy();
});

async function probe(which: typeof h2server, path: string, reportEnd: boolean): Promise<void> {
  await new Promise<void>((resolve) => {
    which.listen(0, "127.0.0.1", () => {
      const session = http2.connect(`http://127.0.0.1:${(which.address() as { port: number }).port}`);
      const request = session.request({ ":path": path });
      request.on("error", () => {});
      request.on("headers", (headers) => {
        const fields = Object.keys(headers)
          .filter((name) => name !== ":status")
          .sort()
          .map((name) => `${name}=${JSON.stringify(headers[name])}`)
          .join(",");
        client.push(`headers ${String(headers[":status"])} ${fields === "" ? "-" : fields}`);
      });
      request.on("continue", () => client.push("continue"));
      request.setEncoding("utf8");
      request.on("data", () => {});
      request.on("end", () => {
        if (reportEnd) client.push("end");
      });
      request.on("close", () => {
        session.close(() => which.close(() => setTimeout(resolve, 20)));
      });
      request.end();
    });
  });
}

await probe(h2server, "/", true);
await probe(closedServer, "/", false);

for (const line of client) console.log(line);
for (const line of server) console.log(line);
