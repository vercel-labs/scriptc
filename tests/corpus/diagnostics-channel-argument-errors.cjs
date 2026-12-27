'use strict';
// node:diagnostics_channel — traceCallback locates its callback with the
// index rules of Array.prototype.at (ToIntegerOrInfinity first, then a
// negative index counts from the end), and the "Received" tail of the
// ERR_INVALID_ARG_TYPE a bad argument raises renders a bigint of any width
// and a long string the way Node does.
const dc = require('diagnostics_channel');

const tc = dc.tracingChannel('corpus:tc-callback-position');
tc.subscribe({ start() {} });

// NaN is ToIntegerOrInfinity's 0, 1.5 truncates to 1, and -1.5 is -1, which
// counts from the end: the last of one argument, the second of two.
tc.traceCallback((cb) => cb(null, 1), NaN, {}, null, (_e, v) => console.log('NaN:', v));
tc.traceCallback((x, cb) => cb(null, x), 1.5, {}, null, 5, (_e, v) => console.log('1.5:', v));
tc.traceCallback((x, cb) => cb(null, x), -1.5, {}, null, 99, (_e, v) => console.log('-1.5:', v));
tc.traceCallback((x, cb) => cb(null, x), -1, {}, null, 7, (_e, v) => console.log('-1:', v));

// Out-of-range positions resolve to undefined, never to a wrapped index.
const invalid = (fn) => {
  try {
    fn();
    console.log('accepted');
  } catch (error) {
    console.log(error.name, error.code, error.message);
  }
};
invalid(() => tc.traceCallback((cb) => cb(null, 1), -100, {}, null, () => {}));
invalid(() => tc.traceCallback((cb) => cb(null, 1), Infinity, {}, null, () => {}));
invalid(() => tc.traceCallback((cb) => cb(null, 1), -Infinity, {}, null, () => {}));

// The channel name accepts a string or a symbol; a bigint names its type,
// and one wider than a 48-digit detail buffer keeps its whole decimal form.
invalid(() => dc.channel(1n));
invalid(() => dc.channel(123456789012345678901234567890123456789012345678901n));
// Past a 256-byte detail buffer: 241 digits, then 300.
invalid(() => dc.channel(BigInt('1'.repeat(241))));
invalid(() => dc.channel(BigInt('1'.repeat(300))));
// A plain object is "an instance of Object"; its Symbol.toStringTag getter
// is never called while the message is built.
let tagReads = 0;
invalid(() =>
  dc.subscribe('corpus:long', {
    get [Symbol.toStringTag]() {
      tagReads++;
      return 'Tagged';
    },
  }),
);
console.log('toStringTag reads:', tagReads);
// A long subscription value is quoted and truncated to 25 UTF-16 units plus
// "...", the cut is a character boundary, and an embedded NUL stays in the
// message.
invalid(() => dc.subscribe('corpus:long', 'x'.repeat(40)));
invalid(() => dc.subscribe('corpus:long', '\u00e9'.repeat(30)));
invalid(() => dc.subscribe('corpus:long', 'y'.repeat(28)));
invalid(() => dc.subscribe('corpus:long', 'a\u0000b'));
// An astral character that ends exactly on the 25th unit is kept whole.
invalid(() => dc.subscribe('corpus:long', 'a'.repeat(23) + '\u{1F600}' + 'b'.repeat(10)));
// The same cut far into a long string, and an astral character as units 27
// and 28 (whole) or 28 and 29 (cut).
invalid(() => dc.subscribe('corpus:long', 'a'.repeat(24) + '\u{1F600}' + 'b'.repeat(200)));
invalid(() => dc.subscribe('corpus:long', 'c'.repeat(26) + '\u{1F600}'));
invalid(() => dc.subscribe('corpus:long', 'c'.repeat(27) + '\u{1F600}'));
invalid(() => dc.subscribe('corpus:long', '\u00e9'.repeat(1 << 19)));
