'use strict';
// Buffer.prototype.copy's offsets on a checked-dynamic receiver — a Buffer held
// as an untyped value, or Buffer.prototype.copy.call(...) on a Buffer or a plain
// Uint8Array. Node runs copyImpl's ladder: Number.isInteger keeps an offset that
// already is a number (values beyond the safe-integer range included), and every
// other value converts through toInteger, whose default 0 covers NaN, ±Infinity
// and anything outside that range. A huge numeric offset therefore starts past
// the destination (0 bytes) or fails the ">= 0" and "<= source length" checks
// instead of collapsing to 0, which would copy the whole source, while a string
// or object that coerces to the same number takes that default.
import { Buffer } from 'node:buffer';

function line(fn, target) {
  try {
    return 'ok ' + String(fn()) + ' ' + target.toString('latin1');
  } catch (e) {
    return e.name + ' ' + String(e.code) + ' ' + e.message;
  }
}

const source = Buffer.from('abcdef');

function targetAt(v) {
  const target = Buffer.alloc(6, 0x2e);
  return line(() => source.copy(target, v), target);
}

function sourceAt(v) {
  const target = Buffer.alloc(6, 0x2e);
  return line(() => source.copy(target, 0, v), target);
}

function endAt(v) {
  const target = Buffer.alloc(6, 0x2e);
  return line(() => source.copy(target, 0, 0, v), target);
}

// Numeric offsets past the safe-integer range stay themselves; every other
// value there takes toInteger's default 0, NaN and ±Infinity included, and a
// negative offset fails the ">= 0" check after flooring.
const offsets = [
  1e20,
  -1e20,
  1e300,
  -1e300,
  9007199254740992,
  -9007199254740992,
  9007199254740991,
  4294967297,
  1.7976931348623157e308,
  -1.7976931348623157e308,
  1.5,
  -0.5,
  NaN,
  Infinity,
  -Infinity,
  '1e20',
  { [Symbol.toPrimitive]: () => 1e20 },
  { [Symbol.toPrimitive]: () => 2 },
  true,
  null,
];
const labels = [
  '1e20',
  '-1e20',
  '1e300',
  '-1e300',
  '2**53',
  '-(2**53)',
  '2**53-1',
  '2**32+1',
  'MAX_VALUE',
  '-MAX_VALUE',
  '1.5',
  '-0.5',
  'NaN',
  'Infinity',
  '-Infinity',
  "'1e20'",
  'object 1e20',
  'object 2',
  'true',
  'null',
];
for (let i = 0; i < offsets.length; i++) {
  const v = offsets[i];
  console.log('targetStart', labels[i], targetAt(v));
  console.log('sourceStart', labels[i], sourceAt(v));
  console.log('sourceEnd', labels[i], endAt(v));
}

// The same offsets through Buffer.prototype.copy.call, which is how Node's
// parallel buffer tests reach the method: a Buffer receiver, and a plain
// Uint8Array receiver that runs the same conversion over its own bytes.
const { copy } = Buffer.prototype;
const receiver = Buffer.from('abcdef');
const bytes = Uint8Array.of(1, 2, 3, 4, 5, 6);
for (let i = 0; i < 4; i++) {
  const v = offsets[i];
  const bufferTarget = Buffer.alloc(6, 0x2e);
  console.log('call targetStart', labels[i], line(() => copy.call(receiver, bufferTarget, v), bufferTarget));
  const byteTarget = Buffer.alloc(6, 0x2e);
  console.log('call u8 targetStart', labels[i], line(() => copy.call(bytes, byteTarget, v), byteTarget));
  const byteFrom = Buffer.alloc(6, 0x2e);
  console.log('call u8 sourceStart', labels[i], line(() => copy.call(bytes, byteFrom, 0, v), byteFrom));
}
