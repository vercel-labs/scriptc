type Mixed = { a: number; [k: string]: number };
const mixed: Mixed = Object.assign(Object.create(null), { a: 1 });
console.log(Object.getPrototypeOf(mixed), "toString" in mixed, mixed.a);
const copy: Record<string, number> = Object.create(null) as Record<string, number>;
copy.one = 1;
console.log(Object.getPrototypeOf(copy) === null, copy.one);
