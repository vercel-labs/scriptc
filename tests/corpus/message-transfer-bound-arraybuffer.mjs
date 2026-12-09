// A bound postMessage still transfers the listed ArrayBuffer.
import { MessageChannel, receiveMessageOnPort } from "node:worker_threads";
const { port1, port2 } = new MessageChannel();
const buffer = new ArrayBuffer(4);
new Uint8Array(buffer).set([1, 2, 3, 4]);
const post = port2.postMessage.bind(port2);
post({ buffer }, [buffer]);
const got = receiveMessageOnPort(port1).message;
console.log("sent", buffer.byteLength, "got", got.buffer.byteLength, [...new Uint8Array(got.buffer)].join(""));
port1.close();
port2.close();
