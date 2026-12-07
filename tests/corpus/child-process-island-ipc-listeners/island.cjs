// Island-side registrations for the process events the forked child's
// channel owns, kept on Node's process object.
exports.listen = () => {
  process.on("message", (message) => console.log("island message", typeof message));
  process.on("disconnect", () => console.log("island disconnect"));
};
