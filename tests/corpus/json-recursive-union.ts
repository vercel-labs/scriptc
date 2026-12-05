type Deep = string | Deep[];

function show(value: Deep): void {
  console.log(JSON.stringify(value));
}

show("x");
