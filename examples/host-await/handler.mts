export async function run(
  input: string,
  read: (request: string) => Promise<string>,
): Promise<string> {
  const normalized: string = input.trim();
  const value: string = await read(normalized.toUpperCase());
  return normalized + ":" + value;
}
