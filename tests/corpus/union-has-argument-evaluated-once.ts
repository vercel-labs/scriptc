const map = new Map<string, number>()
map.set('a', 1)
type View = { has(key: string): boolean }
const view: View = { has: (key) => key === 'b' }

function check(rows: Map<string, number> | View, key: string, log: string[]): boolean {
  return rows.has((log.push('arg'), key))
}

const log: string[] = []
console.log(check(map, 'a', log), log.length)
console.log(check(view, 'b', log), log.length)
