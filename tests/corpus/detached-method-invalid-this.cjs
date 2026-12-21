const crypto = require('node:crypto');

function getOf(headers) {
  return headers.get;
}

const headers = new Headers({ x: '1' });
const get = getOf(headers);
try {
  get.call({});
} catch (error) {
  console.log('Headers.get on an object:', error.name, error.code);
}
try {
  get();
} catch (error) {
  console.log('Headers.get detached:', error.name, error.code);
}

const getReader = ReadableStream.prototype.getReader;
try {
  getReader.call({});
} catch (error) {
  console.log('ReadableStream.getReader on an object:', error.name, error.code);
}

const cipher = crypto.createCipheriv('aes-128-cbc', Buffer.alloc(16), Buffer.alloc(16));
const final = cipher.final;
try {
  final();
} catch (error) {
  console.log('Cipheriv.final detached:', error.name, error.code);
}
const dh = crypto.createDiffieHellman(512);
const generateKeys = dh.generateKeys;
try {
  generateKeys.call(headers);
} catch (error) {
  console.log('DiffieHellman.generateKeys on a Headers:', error.name, error.code);
}
