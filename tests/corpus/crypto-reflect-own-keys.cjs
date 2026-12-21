'use strict';
const crypto = require('node:crypto');

function ownKeyStrings(value) {
  return JSON.stringify(
    Reflect.ownKeys(value).filter(
      (key) => typeof key === 'string' && key !== '_decoder' && key !== '_options',
    ),
  );
}

const group = crypto.getDiffieHellman('modp5');
console.log('group:', ownKeyStrings(group), group.verifyError);
const dh = crypto.createDiffieHellman(512);
console.log('dh:', ownKeyStrings(dh), dh.verifyError);
const ecdh = crypto.createECDH('prime256v1');
console.log('ecdh:', ownKeyStrings(ecdh));
const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.alloc(16, 1), Buffer.alloc(16, 2));
console.log('cipher:', ownKeyStrings(cipher));

function keysOf(value) {
  return ownKeyStrings(value);
}
console.log('helper:', keysOf(crypto.getDiffieHellman('modp5')));

const keys = Reflect.ownKeys;
console.log(
  'aliased:',
  JSON.stringify(keys(crypto.getDiffieHellman('modp5')).filter((key) => typeof key === 'string')),
);

console.log('plain:', ownKeyStrings({ a: 1 }), ownKeyStrings({}), ownKeyStrings([4, 5]));

function put(h) {
  return Object.defineProperty(h, 'note', { value: 7 });
}

put(dh);
put(ecdh);
console.log('defined:', ownKeyStrings(dh), dh.note, dh.verifyError);
console.log('definedEcdh:', ownKeyStrings(ecdh), ecdh.note);
console.log(
  'bracket:',
  JSON.stringify(
    Reflect['ownKeys'](dh).filter((key) => typeof key === 'string'),
  ),
);
console.log('bracketDescriptor:', Reflect['getOwnPropertyDescriptor'](dh, 'note').value);
console.log('names:', JSON.stringify(Object.getOwnPropertyNames(dh)));

const map = new Map([['a', 1]]);
const set = new Set([1]);
console.log('map:', ownKeyStrings(map), Reflect['ownKeys'](map).length, map.size);
console.log('set:', ownKeyStrings(set), Reflect['ownKeys'](set).length, set.size);
