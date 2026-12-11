// Which targets NODE_USE_ENV_PROXY routes through the proxy: each URL comes
// from argv, and the process environment carries the proxy and NO_PROXY.
// A proxied fetch gets the proxy's answer; a direct one fails to resolve a
// .test host.
for (const url of process.argv.slice(2)) {
  try {
    const res = await fetch(url);
    console.log(url, "proxy", res.status, await res.text());
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause;
    console.log(url, "direct", cause?.code ?? (err as Error).message);
  }
}
