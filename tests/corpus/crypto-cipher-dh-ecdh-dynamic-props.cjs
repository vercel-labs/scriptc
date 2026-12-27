'use strict';
const crypto = require('node:crypto');

const key = Buffer.alloc(16, 1);
const iv = Buffer.alloc(16, 2);

const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
cipher.tag = 'c';
console.log('cipher:', cipher.tag, Object.hasOwn(cipher, 'tag'), 'tag' in cipher);
Object.defineProperty(cipher, 'label', { value: 7, enumerable: true, configurable: true });
console.log('descriptor:', JSON.stringify(Object.getOwnPropertyDescriptor(cipher, 'label')));
console.log('keys:', JSON.stringify(Object.keys(cipher).filter((k) => k !== '_decoder' && k !== '_options')));
delete cipher.tag;
console.log('after delete:', cipher.tag, Object.hasOwn(cipher, 'tag'));

const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
decipher.tag = 'd';
console.log('decipher:', decipher.tag, Object.hasOwn(decipher, 'tag'));

const dh = crypto.createDiffieHellman(512);
console.log('dh keys:', JSON.stringify(Object.keys(dh)), 'verifyError:', dh.verifyError);
console.log('verifyError descriptor:', JSON.stringify(Object.getOwnPropertyDescriptor(dh, 'verifyError')));
try {
  dh.verifyError = 4;
  console.log('verifyError set: no throw');
} catch (error) {
  console.log('verifyError set:', error.name);
}
try {
  Object.defineProperty(dh, 'verifyError', { value: 7 });
  console.log('verifyError define: no throw');
} catch (error) {
  console.log('verifyError define:', error.name);
}
console.log('verifyError after:', dh.verifyError, JSON.stringify(Object.keys(dh)));
dh.tag = 'h';
console.log('dh after write:', JSON.stringify(Object.keys(dh)), dh.tag, Object.hasOwn(dh, 'verifyError'));

const group = crypto.getDiffieHellman('modp5');
group.tag = 'g';
console.log('group:', group.tag, JSON.stringify(Object.keys(group)), group.verifyError);

const ecdh = crypto.createECDH('prime256v1');
ecdh.tag = 'e';
console.log('ecdh:', ecdh.tag, JSON.stringify(Object.keys(ecdh)), Object.hasOwn(ecdh, 'tag'));
delete ecdh.tag;
console.log('ecdh after delete:', ecdh.tag, JSON.stringify(Object.keys(ecdh)));

const fresh = crypto.getDiffieHellman('modp5');
console.log('first hasOwn:', Object.hasOwn(fresh, 'verifyError'), JSON.stringify(Object.keys(fresh)));
try {
  delete fresh.verifyError;
  console.log('strict delete: no throw');
} catch (error) {
  console.log('strict delete:', error.name);
}

function setCustom(value) {
  value.custom = 1;
}
const untyped = crypto.createCipheriv('aes-128-cbc', key, iv);
setCustom(untyped);
console.log('untyped write:', untyped.custom, Object.hasOwn(untyped, 'custom'));

const untypedDh = crypto.createDiffieHellman(512);
const untypedEcdh = crypto.createECDH('prime256v1');
console.log(
  'cipher methods:',
  ['final', 'update', 'setAutoPadding'].map((name) => typeof untyped[name]).join(' '),
);
console.log('dh methods:', ['getPrime', 'getPublicKey', 'computeSecret'].map((name) => typeof untypedDh[name]).join(' '));
console.log('ecdh methods:', ['getPublicKey', 'generateKeys', 'nope'].map((name) => typeof untypedEcdh[name]).join(' '));
const detached = untyped['final'];
try {
  detached();
  console.log('detached: no throw');
} catch (error) {
  console.log('detached:', error.name, error.code);
}
console.log('lengths:', untyped['final'].length, untypedDh['computeSecret'].length);

function ownKeys(value) {
  return Object.keys(value);
}
function dropOwn(value, key) {
  return Reflect.deleteProperty(value, key);
}
const helperGroup = crypto.getDiffieHellman('modp5');
console.log('helper keys:', JSON.stringify(ownKeys(helperGroup)));
console.log('helper delete:', dropOwn(helperGroup, 'verifyError'), JSON.stringify(ownKeys(helperGroup)));
const names = Object.keys;
const drop = Reflect.deleteProperty;
const aliasedGroup = crypto.getDiffieHellman('modp5');
console.log('aliased keys:', JSON.stringify(names(aliasedGroup)), drop(aliasedGroup, 'verifyError'));
for (let i = 0; i < 200; i++) ownKeys(crypto.getDiffieHellman('modp5'));
console.log('read-only loop:', JSON.stringify(ownKeys(crypto.getDiffieHellman('modp5'))));

console.log(
  'cipher base methods:',
  ['update', 'final', 'setAAD', 'setAutoPadding'].map((name) => cipher[name] === decipher[name]).join(' '),
);
console.log('cipher own methods:', typeof cipher.getAuthTag, typeof decipher.setAuthTag);
const sharedDh = crypto.createDiffieHellman(512);
const sharedGroup = crypto.getDiffieHellman('modp5');
console.log(
  'dh base methods:',
  ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey']
    .map((name) => sharedDh[name] === sharedGroup[name])
    .join(' '),
);
console.log('dh own methods:', typeof sharedDh.setPrivateKey, typeof sharedGroup.setPrivateKey);
console.log(
  'dh cross call:',
  sharedGroup.getPrime.call(sharedDh, 'hex').length,
  sharedDh.getPrime.call(sharedGroup, 'hex').length,
);
