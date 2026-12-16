let data: number[] = [1, 2, 3];
export const leafTable = { size: data.length };

export function leaf(): number {
  return data.length + leafTable.size;
}
