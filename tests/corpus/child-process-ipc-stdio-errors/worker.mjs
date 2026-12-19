process.on("message", (message) => {
  if (message.act === "child-double") {
    console.log("child connected", process.connected);
    process.disconnect();
    console.log("child after first", process.connected);
    try {
      process.disconnect();
      console.log("child second returned");
    } catch (error) {
      console.log("child second", error.code, JSON.stringify(error.message));
    }
    return;
  }
  if (message.act === "wait") process.send({ act: "ready" });
});
