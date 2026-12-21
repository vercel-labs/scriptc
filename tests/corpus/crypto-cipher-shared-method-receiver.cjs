'use strict';
const crypto = require('node:crypto');
const { ReadableStream } = require('node:stream/web');

const key = Buffer.alloc(16, 1);
const iv = Buffer.alloc(12, 2);

const cipher = crypto.createCipheriv('aes-128-gcm', key, iv);
cipher.setAAD(Buffer.from('header'));
const sealed = Buffer.concat([cipher.update('payload'), cipher.final()]);
const tag = cipher.getAuthTag();

const decipher = crypto.createDecipheriv('aes-128-gcm', key, iv);
console.log('shared:', decipher.setAAD === cipher.setAAD);

const setAAD = decipher.setAAD;
const chained = setAAD.call(decipher, Buffer.from('header'));
console.log(
  'receiver:',
  chained === decipher,
  typeof chained.setAuthTag,
  typeof chained.getAuthTag,
);

chained.setAuthTag(tag);
console.log('plaintext:', Buffer.concat([decipher.update(sealed), decipher.final()]).toString());

new ReadableStream({
  start(controller) {
    controller.close();
  },
});
console.log('stream:', typeof ReadableStream);
