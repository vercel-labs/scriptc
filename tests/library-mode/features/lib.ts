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
