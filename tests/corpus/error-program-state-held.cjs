var heldError = Error;
Error.stackTraceLimit = 0;
Error.prepareStackTrace = undefined;
console.log(Error.stackTraceLimit, heldError === Error);
