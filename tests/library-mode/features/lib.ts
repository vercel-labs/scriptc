// K9/K4 fixture: process.features inside a library archive. A flag read goes
// through the flags object the archive carries, a write lasts for the rest of
// the session, and the object resets with the instance.
export function tlsFlag(): boolean {
  return process.features.tls;
}

export function quicFlag(): boolean {
  return process.features.quic;
}

export function flagKeys(): number {
  return Object.keys(process.features).length;
}

export function clearTls(): boolean {
  const features: any = process.features;
  features.tls = false;
  return process.features.tls;
}
