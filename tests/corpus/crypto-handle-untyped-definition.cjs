'use strict';
const crypto = require('node:crypto');

function put(h) {
  return Object.defineProperty(h, 'note', { value: 7 });
}

const dh = crypto.createDiffieHellman(512);
put(dh);
console.log('dh:', dh.note, dh.verifyError);
const ecdh = crypto.createECDH('prime256v1');
console.log('ecdh:', typeof put(ecdh), ecdh.note);
