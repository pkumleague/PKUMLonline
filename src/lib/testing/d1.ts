import type { DatabaseSync } from 'node:sqlite'

/** SQLite-backed D1 test adapter: batches include reads and roll back atomically. */
export function testD1(db: DatabaseSync, role: string | null = null) {
  function prepare(sql: string) {
    let values: any[] = []
    const statement = {
      bind(...args: any[]) { values = args; return statement },
      async first() {
        if (sql.includes('join profiles')) return role ? { id: 'tester', role, email: 'test@example.com' } : null
        return db.prepare(sql).get(...values) ?? null
      },
      async all() { return { results: db.prepare(sql).all(...values) } },
      async run() { return db.prepare(sql).run(...values) },
      execute() {
        const prepared = db.prepare(sql)
        if (prepared.columns().length) return { results: prepared.all(...values), success: true }
        prepared.run(...values)
        return { results: [], success: true }
      },
    }
    return statement
  }
  return {
    prepare,
    async batch(statements: ReturnType<typeof prepare>[]) {
      db.exec('BEGIN')
      try {
        const results = statements.map((statement) => statement.execute())
        db.exec('COMMIT')
        return results
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
}
