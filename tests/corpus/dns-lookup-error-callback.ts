import { lookup, lookupService, type LookupAddress } from "node:dns";

lookup("nonexistent.invalid", (error: NodeJS.ErrnoException | null, address: string, family: number) => {
  console.log("lookup", error?.code, typeof address, typeof family);
  lookup(
    "nonexistent.invalid",
    { all: true },
    (allError: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => {
      console.log("all", allError?.code, typeof addresses);
      lookupService(
        "1.2.3.4",
        1,
        (serviceError: NodeJS.ErrnoException | null, hostname: string, service: string) => {
          console.log("service", serviceError?.code, typeof hostname, typeof service);
          lookup("localhost", (foundError: NodeJS.ErrnoException | null, found: string) => {
            if (foundError) return;
            console.log("found", found.toUpperCase(), typeof found);
            lookup(
              "nonexistent.invalid",
              function (_defaultError: NodeJS.ErrnoException | null, address = "fallback", family = 0) {
                console.log("defaults", arguments.length, address, family);
              },
            );
          });
        },
      );
    },
  );
});
