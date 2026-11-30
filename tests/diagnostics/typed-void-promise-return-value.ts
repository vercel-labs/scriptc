async function answer(): Promise<void> {
  return 9 as never;
}
async function main(): Promise<void> {
  console.log(await answer());
}
void main();
