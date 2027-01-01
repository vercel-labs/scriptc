type RowView = { forEach(cb: (value: number) => void): void }

function run(rows: Map<string, number> | RowView) {
  rows.forEach((value) => console.log(value))
}

const map = new Map<string, number>()
map.set('a', 1)
const view: RowView = {
  forEach(cb) {
    cb(2)
  },
}
run(map)
run(view)
