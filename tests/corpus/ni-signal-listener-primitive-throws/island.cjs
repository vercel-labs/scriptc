module.exports = {
  register() {
    const text = "primitive-boom-" + "x".repeat(200);
    process.on("SIGUSR1", () => {
      throw text;
    });
  },
};
