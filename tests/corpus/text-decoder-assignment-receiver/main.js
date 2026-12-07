var decoder = new TextDecoder()
console.log((decoder = new TextDecoder()).decode(new Uint8Array([104, 105])))
var labelled = new TextDecoder()
console.log((labelled = new TextDecoder('utf-8')).decode(new Uint8Array([0x68, 0x69])))
