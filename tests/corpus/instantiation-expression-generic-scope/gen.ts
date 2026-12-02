export async function generateText<A, B, C>(x: A): Promise<B | C> {
  return x as unknown as B;
}
