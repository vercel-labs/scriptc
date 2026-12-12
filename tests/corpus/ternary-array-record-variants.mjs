function emit(index) {
  const chunks = index === 0
    ? [{ input: "first", type: "call" }]
    : index === 1
      ? [{ input: "second", type: "call" }]
      : [
          { id: "t1", type: "start" },
          { delta: "ok", id: "t1", type: "delta" },
          { id: "t1", type: "end" },
        ];
  for (const chunk of chunks) console.log(JSON.stringify(chunk));
}

emit(0);
emit(1);
emit(2);
