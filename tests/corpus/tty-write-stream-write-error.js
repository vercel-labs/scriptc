// A write to a tty.WriteStream's descriptor that fails reports 'error' on
// that stream — whatever its descriptor number, which is 3 or higher here.
import fs from 'node:fs';
import tty from 'node:tty';

let master;
try {
  master = fs.openSync('/dev/ptmx', fs.constants.O_RDWR);
} catch (error) {
  console.log('unavailable', error.code);
}

if (master !== undefined) {
  const stream = tty.WriteStream(master);
  fs.closeSync(master);
  stream.on('error', (error) => console.log('error', error.code));
  stream.write('x');
  setTimeout(() => console.log('end'), 100);
}
