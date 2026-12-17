process.send?.({
  cwd: process.cwd(),
  probe: process.env["SCRIPTC_OPTIONAL_PROBE"] ?? "none",
});
setTimeout(() => process.exit(0), 10);
