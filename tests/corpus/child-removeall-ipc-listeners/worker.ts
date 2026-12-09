setTimeout(() => {
  process.send?.({ hello: 1 });
  setTimeout(() => process.exit(0), 20);
}, 60);
