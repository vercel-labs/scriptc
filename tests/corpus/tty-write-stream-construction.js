// tty.WriteStream(fd) without `new` validates the descriptor as Node does,
// then answers a stream over that descriptor. invalid descriptors throw
// ERR_INVALID_FD (RangeError) and a non-terminal descriptor throws
// ERR_TTY_INIT_FAILED; the corpus runs where /dev/tty may or may not exist,
// so the probe reports codes only.
import fs from 'node:fs';
import tty from 'node:tty';

const attempt = (label, run) => {
  try {
    console.log(label, 'ok', JSON.stringify(run()));
  } catch (error) {
    console.log(label, 'err', error.code);
  }
};

attempt('negative', () => tty.WriteStream(-1));
attempt('fractional', () => tty.WriteStream(1.5));
attempt('int32-overflow', () => tty.WriteStream(2147483648));
attempt('regular-file', () => {
  const fd = fs.openSync('/dev/null', 'r');
  try {
    return tty.WriteStream(fd);
  } finally {
    fs.closeSync(fd);
  }
});
attempt('dev-tty', () => {
  const fd = fs.openSync('/dev/tty', fs.constants.O_NONBLOCK);
  try {
    return [tty.WriteStream(fd).columns, tty.WriteStream(fd).rows];
  } finally {
    fs.closeSync(fd);
  }
});
