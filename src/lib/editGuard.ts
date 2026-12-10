// @ts-nocheck
export const editConflictMessage = '该记录已被其他账号或页面修改，本次未保存。请刷新页面，核对最新内容后再操作。'

export function editConflict() {
  return Object.assign(new Error(editConflictMessage), { status: 409 })
}

export async function editVersion(db, resource, id) {
  const row = await db.prepare('select version from edit_versions where resource = ?1 and record_id = ?2').bind(resource, id).first()
  return row?.version ?? 0
}

// Add the precondition and the resulting version read to the SAME transaction
// as the actual write. A failed guard rolls back everything, including snapshots.
export function guardedDatabase(db, resource, id, expectedHeader) {
  let expected = expectedHeader !== null && /^\d+$/.test(expectedHeader) ? Number(expectedHeader) : null
  let committedVersion = null
  async function batch(statements) {
    if (!statements.some((s) => s.isWrite)) return db.batch(statements.map((s) => s.raw))
    if (expected === null) throw editConflict()
    try {
      const results = await db.batch([
        db.prepare(`insert into edit_conflict_guard select 1 where
          coalesce((select version from edit_versions where resource = ?1 and record_id = ?2), 0) != ?3`)
          .bind(resource, id, expected),
        ...statements.map((s) => s.raw),
        // Even an accepted no-op delete consumes its version, so two requests
        // based on the same edit snapshot cannot both be accepted.
        db.prepare('update edit_versions set version = version + 1 where resource = ?1 and record_id = ?2').bind(resource, id),
        db.prepare('select version from edit_versions where resource = ?1 and record_id = ?2').bind(resource, id),
      ])
      committedVersion = results[results.length - 1].results[0]?.version ?? expected
      expected = committedVersion
      return results.slice(1, -2)
    } catch (error) {
      if (await editVersion(db, resource, id) !== expected) throw editConflict()
      throw error
    }
  }
  function prepare(sql) {
    let raw = db.prepare(sql)
    const statement = {
      get raw() { return raw },
      isWrite: /^\s*(insert|update|delete|replace)\b/i.test(sql),
      bind(...values) { raw = raw.bind(...values); return statement },
      first(...args) { return raw.first(...args) },
      all(...args) { return raw.all(...args) },
      async run() { return (await batch([statement]))[0] },
    }
    return statement
  }
  return { prepare, batch, get committedVersion() { return committedVersion } }
}
