type RowView = { get(key: string): unknown }

function read(rows: Map<string, number> | RowView) {
  return rows.get('a')
}

const map = new Map<string, number>()
map.set('a', 42)
const view: RowView = { get: () => 'text' }
console.log(read(map))
console.log(read(view))
