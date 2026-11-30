/* NO_PROXY routing through the shim's EnvHttpProxyAgent against the real
 * package: which targets go through the proxy and which connect directly.
 * A target host that does not resolve reports ENOTFOUND when it goes
 * direct, and the proxy's 204 when it is proxied. */
import { EnvHttpProxyAgent, request } from "undici";
import * as net from "node:net";

const proxy = net.createServer((sock) => {
  sock.on("error", () => {});
  let buffer = "";
  sock.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("latin1");
    if (!buffer.includes("\r\n\r\n")) return;
    const head = buffer;
    buffer = "";
    if (head.startsWith("CONNECT ")) {
      sock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      return;
    }
    sock.end("HTTP/1.1 204 No Content\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
  });
});

const outcome = async (agent: EnvHttpProxyAgent, url: string): Promise<string> => {
  try {
    const res = await request(url, { dispatcher: agent, method: "GET" });
    await res.body.dump();
    return "proxy " + res.statusCode;
  } catch (err) {
    const code = err instanceof Error ? (err as { code?: string }).code : undefined;
    return "direct " + String(code);
  }
};

proxy.listen(0, "127.0.0.1", () => {
  const address = proxy.address();
  if (address === null || typeof address === "string") return;
  const proxyUrl = `http://127.0.0.1:${address.port}`;
  const cases: Array<[string, string, string]> = [
    ["bare-apex", "a.test", "http://a.test/"],
    ["bare-sub", "a.test", "http://sub.a.test/"],
    ["bare-other", "a.test", "http://b.test/"],
    ["dot-apex", ".a.test", "http://a.test/"],
    ["dot-sub", ".a.test", "http://sub.a.test/"],
    ["wild-apex", "*.a.test", "http://a.test/"],
    ["wild-sub", "*.a.test", "http://sub.a.test/"],
    ["star", "*", "http://a.test/"],
    ["star-in-list", "a.test,*", "http://b.test/"],
    ["space-separated", "a.test b.test", "http://b.test/"],
    ["port-hit", "a.test:8080", "http://a.test:8080/"],
    ["port-miss", "a.test:8080", "http://a.test/"],
  ];
  void (async () => {
    for (const [label, noProxy, url] of cases) {
      const agent = new EnvHttpProxyAgent({ httpProxy: proxyUrl, noProxy });
      console.log(label, await outcome(agent, url));
      await agent.close();
    }
    proxy.close();
  })();
});
