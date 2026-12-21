'use strict';
const crypto = require('node:crypto');

const group = crypto.getDiffieHellman('modp5');
console.log(
  'group methods:',
  ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey']
    .map((name) => typeof group[name])
    .join(' '),
);
console.log('group own methods:', typeof group.setPrivateKey, typeof group.setPublicKey);
console.log('prime:', group.getPrime('hex').length, group.getGenerator('hex'));
console.log('keys:', typeof group.generateKeys(), typeof group.getPublicKey('hex'), typeof group.getPrivateKey('hex'));
const detached = group.getPrime;
try {
  detached();
} catch (error) {
  console.log('detached getPrime:', error.name, error.code);
}
console.log('verifyError:', group.verifyError, JSON.stringify(Object.keys(group)));

group.tag = 'g';
console.log('own property:', group.tag, Object.hasOwn(group, 'tag'), JSON.stringify(Object.keys(group)));

const dh = crypto.createDiffieHellman(512);
console.log(
  'shared method values:',
  ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey']
    .map((name) => dh[name] === group[name])
    .join(' '),
);
console.log('dh own methods:', typeof dh.setPrivateKey, typeof dh.setPublicKey);
console.log(
  'dh methods:',
  ['generateKeys', 'computeSecret', 'getPrime', 'getGenerator', 'getPublicKey', 'getPrivateKey']
    .map((name) => typeof dh[name])
    .join(' '),
);
console.log('verifyError:', dh.verifyError, JSON.stringify(Object.keys(dh)));
console.log('cross call:', group.getPrime.call(dh, 'hex').length, dh.getPrime.call(group, 'hex').length);
