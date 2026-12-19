// tty.WriteStream over descriptors 3 and up: the stream registry grows when
// a second descriptor is constructed, and every stream handed out before that
// stays live — its handle, its properties, and its listeners.
import fs from 'node:fs';
import tty from 'node:tty';

let master;
try {
  master = fs.openSync('/dev/ptmx', fs.constants.O_RDWR);
} catch (error) {
  console.log('unavailable', error.code);
}

if (master !== undefined) {
  const first = tty.WriteStream(master);
  const secondFd = fs.openSync('/dev/ptmx', fs.constants.O_RDWR);
  const second = tty.WriteStream(secondFd);
  console.log('first', first.columns, first.rows);
  console.log('second', second.columns, second.rows);
  fs.closeSync(secondFd);
  fs.closeSync(master);
}
