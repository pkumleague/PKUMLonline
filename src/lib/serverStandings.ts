// @ts-nocheck
import { buildStandingsSnapshot, standingsRulesKey, standingsSeason } from './standingsSnapshot'

// Source records and their derived snapshot commit together. The guard's unique
// constraint aborts the whole batch if another writer changed the source since
// our consistent read; then recompute from the new source and retry.
export async function commitStandings(db, statements = [], change = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [source, games, penalties] = await db.batch([
      db.prepare('select version from standings_source where id = 1'),
      db.prepare('select * from games order by date asc'),
      db.prepare('select * from penalties where season = ?1 order by date desc, created_at desc, id').bind(standingsSeason),
    ])
    const version = source.results[0].version
    let gameRows = games.results
    let penaltyRows = penalties.results
    const gameChanges = change.games ?? (change.gameId ? [{ id: change.gameId, patch: change.game }] : [])
    for (const item of gameChanges) {
      const current = gameRows.find((g) => g.id === item.id)
      gameRows = gameRows.filter((g) => g.id !== item.id)
      if (item.patch && current) gameRows.push({ ...current, ...item.patch })
    }
    gameRows.sort((a, b) => a.date.localeCompare(b.date))
    if (change.penaltyId) {
      penaltyRows = penaltyRows.filter((p) => p.id !== change.penaltyId)
      if (change.penalty) penaltyRows.push(change.penalty)
    }
    const payload = buildStandingsSnapshot(gameRows.map((g) => ({
      ...g, seats: typeof g.seats === 'string' ? JSON.parse(g.seats) : g.seats,
    })), penaltyRows)
    try {
      await db.batch([
        db.prepare('insert into standings_source (id, version) select 1, 0 where (select version from standings_source where id = 1) != ?1').bind(version),
        ...statements,
        db.prepare(`insert into standings_snapshots (season, source_version, rules_key, payload)
          values (?1, (select version from standings_source where id = 1), ?2, ?3)
          on conflict(season) do update set source_version = excluded.source_version,
          rules_key = excluded.rules_key, payload = excluded.payload, updated_at = datetime('now')`)
          .bind(standingsSeason, standingsRulesKey, JSON.stringify(payload)),
      ])
      return payload
    } catch (err) {
      if (err.status === 409) throw err
      const latest = await db.prepare('select version from standings_source where id = 1').first()
      if (latest.version === version) throw err
    }
  }
  throw new Error('积分榜更新冲突，请重新保存；本次操作未保存')
}

export async function readStandings(db) {
  const row = await db.prepare(`select payload from standings_snapshots
    where season = ?1 and rules_key = ?2
    and source_version = (select version from standings_source where id = 1)`)
    .bind(standingsSeason, standingsRulesKey).first()
  return row ? JSON.parse(row.payload) : commitStandings(db)
}
