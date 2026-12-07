type RowView = { get(key: string): number | undefined; set(key: string, value: number): unknown }

function write(rows: Map<string, number> | RowView) {
  rows.set('a', 42)
  return rows.get('a')
}

const map = new Map<string, number>()
const view: RowView = {
  get: (key) => map.get(key),
  set: (key, value) => {
    map.set(key, value)
  },
}
console.log(write(map))
console.log(write(view))
