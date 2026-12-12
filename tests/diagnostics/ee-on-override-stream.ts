// A stream-rooted subclass keeps the whole emitter-surface fence: the
// runtime stream machinery emits its events internally, past any override.
import { Readable } from "node:stream";

class StreamForwarder extends Readable {
  on(event: string, listener: (...args: any[]) => void): this {
    console.log(`registered ${event}`);
    return super.on(event, listener);
  }
  _read(): void {}
}

console.log(new StreamForwarder());
