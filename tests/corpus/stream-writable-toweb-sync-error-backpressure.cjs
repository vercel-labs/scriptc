'use strict';
const { Writable } = require('node:stream');

let calls = 0;
const writable = new Writable({
  highWaterMark: 1,
  write(chunk, encoding, callback) {
    calls++;
    if (calls === 2) {
      // A synchronous error from _write while the first chunk is still
      // backpressured: the adapter's end-of-stream handling runs inside the
      // write and retires it before the write call itself returns.
      this.emit('error', new Error('sync-boom'));
      return;
    }
    callback();
  },
});
writable.on('error', () => {});

const stream = Writable.toWeb(writable);
const writer = stream.getWriter();
writer.write(Buffer.alloc(2)).catch(() => {});
writer.write(Buffer.alloc(2)).catch(() => {});

setTimeout(() => {
  console.log('calls', calls);
  console.log('destroyed', writable.destroyed);
}, 50);
