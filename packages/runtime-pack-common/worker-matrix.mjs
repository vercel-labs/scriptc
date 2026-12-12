/** Worker executables use the same runtime ABI with context-local state.
 * Every selected runtime object must agree on TLS, including optional units.
 * Ordinary and library executables retain their existing object variants. */
export function withWorkerRuntimeVariants(matrix) {
  if (matrix.target.object_format === "wasm") return matrix;
  const sources = [
    "scr_worker.c",
    "scr_worker_events.c",
    "scr_worker_locks.c",
    "scr_mailbox.c",
    "scr_message.c",
  ];
  return {
    ...matrix,
    runtime_units: [
      ...matrix.runtime_units.map((unit) => ({
        ...unit,
        variants: unit.variants.flatMap((variant) => [
          { ...variant, when: { ...variant.when, workers: false } },
          ...[
            {
              ...variant,
              id: `${variant.id}-workers`,
              when: { ...variant.when, workers: true },
              defines: [...variant.defines, "SCR_WORKERS"],
            },
          ],
        ]),
      })),
      ...sources.map((source) => ({
        source,
        predicate: "workers",
        // scr_message.c also has an object model build: a message's transfer
        // list can detach an ArrayBuffer through the mutable-buffers registry,
        // whose table exists only in SCR_JS_OBJECT_MODEL builds. A worker
        // program with the object model links that twin; every other worker
        // program keeps the plain worker object.
        variants:
          source === "scr_message.c" || source === "scr_worker_events.c"
            ? [
                { id: "workers", when: { workers: true }, defines: ["SCR_WORKERS"] },
                {
                  id: "js-om-workers",
                  when: { workers: true, jsObjectModel: true },
                  defines: ["SCR_WORKERS", "SCR_JS_OBJECT_MODEL"],
                },
              ]
            : [{ id: "workers", when: { workers: true }, defines: ["SCR_WORKERS"] }],
      })),
    ],
  };
}
