// A program's own Blob class, distinct from the global Blob.
export class Blob {
  readonly size: number;
  readonly type: string = "";
  private data: Uint8Array;
  constructor(parts: any[] = []) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (const part of parts) {
      const bytes = typeof part === "string" ? new TextEncoder().encode(part) : new Uint8Array(part);
      chunks.push(bytes);
      total += bytes.length;
    }
    const all = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    this.data = all;
    this.size = total;
  }
}
