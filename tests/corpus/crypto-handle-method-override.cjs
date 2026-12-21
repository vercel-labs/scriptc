// A method read from a cipher or a key agreement handle runs the class's
// implementation after the program writes that same value back over the
// property, as Node runs it; the write is an own property over a prototype
// method, not a replacement of it.
'use strict';
const crypto = require('node:crypto');

const key = Buffer.alloc(16, 1);
const iv = Buffer.alloc(16, 2);

const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
const savedUpdate = cipher.update;
cipher.update = savedUpdate;
console.log('saved update:', cipher.update(Buffer.from('hello')).length, cipher.update === savedUpdate);
const savedFinal = cipher.final;
cipher.final = savedFinal;
console.log('saved final:', cipher.final().length, typeof cipher.update);

const dh = crypto.createDiffieHellman(512);
const savedGenerate = dh.generateKeys;
dh.generateKeys = savedGenerate;
console.log('dh generate:', typeof dh.generateKeys('hex'), dh.getPrivateKey === dh.getPrivateKey);

const ecdh = crypto.createECDH('prime256v1');
ecdh.generateKeys();
const savedPublic = ecdh.getPublicKey;
ecdh.getPublicKey = savedPublic;
console.log('ecdh public:', typeof ecdh.getPublicKey('hex'), ecdh.getPublicKey === savedPublic);
