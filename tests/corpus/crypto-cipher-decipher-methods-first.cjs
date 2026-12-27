'use strict';
const crypto = require('node:crypto');

const key = Buffer.alloc(16, 4);
const iv = Buffer.alloc(16, 5);

const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
console.log('decipher methods:', ['update', 'final', 'setAAD', 'setAutoPadding', 'setAuthTag'].map((name) => typeof decipher[name]).join(' '));
console.log('decipher final length:', decipher.final.length);
const detached = decipher.final;
try {
  detached('00');
} catch (error) {
  console.log('detached final:', error.name, error.code);
}
const update = decipher.update;
try {
  update.call({}, 'ab');
} catch (error) {
  console.log('update on an object:', error.name, error.code);
}
console.log('unmodeled:', typeof decipher.notAMethod, decipher.missing);

decipher.tag = 'd';
console.log(
  'own property:',
  decipher.tag,
  Object.hasOwn(decipher, 'tag'),
  JSON.stringify(Object.keys(decipher).filter((k) => k !== '_decoder' && k !== '_options')),
);

const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
console.log('shared method values:', cipher.final === decipher.final, cipher.update === decipher.update);
console.log('cipher methods:', ['update', 'final', 'setAAD', 'setAutoPadding', 'getAuthTag'].map((name) => typeof cipher[name]).join(' '));
const plainCipher = crypto.createCipheriv('aes-128-cbc', key, iv);
const encrypted = plainCipher.update('hello', 'utf8', 'hex') + plainCipher.final('hex');
const plainDecipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
console.log('roundtrip:', encrypted, plainDecipher.update(encrypted, 'hex', 'utf8') + plainDecipher.final('utf8'));
