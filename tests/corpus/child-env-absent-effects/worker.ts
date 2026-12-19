process.send?.({ probe: process.env["SCRIPTC_TEST_ENV"] ?? "unset" });
setTimeout(() => process.exit(0), 10);
