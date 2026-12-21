'use strict';
const crypto = require('node:crypto');

const group = crypto.getDiffieHellman('modp5');
const keys = Reflect['ownKeys'](group).filter((key) => typeof key === 'string');
console.log('keys:', JSON.stringify(keys), group.verifyError);
const dh = crypto.createDiffieHellman(512);
console.log('descriptor:', Reflect['getOwnPropertyDescriptor'](dh, 'verifyError').value);
