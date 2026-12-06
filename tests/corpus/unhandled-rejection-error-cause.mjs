// @exit: 1
Promise.reject(new TypeError("outer", { cause: new Error("inner") }));
