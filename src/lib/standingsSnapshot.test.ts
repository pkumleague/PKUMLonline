import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { onRequest } from '../../functions/api/[[path]]'
import { commitStandings, readStandings } from './serverStandings'
import { buildStandingsSnapshot, standingsRulesKey } from './standingsSnapshot'
import { testD1 } from './testing/d1'
import { stageTeamBoard } from './teamStandings'
import { aggregatePlayerBoard } from './aggregate'
import { computePlayerBoard } from './standings'
import { mapDbGame } from './renderSchedule'
import roster from '../../data/current_roster.json'
import teams from '../../data/teams.json'

const databases: DatabaseSync[] = []
afterEach(() => { databases.splice(0).forEach((db) => db.close()) })

function setup() {
  const sql = new DatabaseSync(':memory:')
  databases.push(sql)
  const directory = new URL('../../migrations/', import.meta.url)
  for (const filename of readdirSync(directory).filter((name) => name.endsWith('.sql')).sort()) {
    sql.exec(readFileSync(new URL(filename, directory), 'utf8'))
  }
  const DB = testD1(sql, 'admin')
  const seats = teams.teams.slice(0, 4).map((t, i) => ({
    seat: ['东', '南', '西', '北'][i], team: t.name,
    player: roster.teams.find((r) => r.name === t.name)!.roster[0],
    points: [42000, 28000, 18000, 12000][i], rank: i + 1,
  }))
  function insertGame(id: string, status = 'upcoming') {
    sql.prepare(`insert into games (id,season,stage,date,round,status,seats)
      values (?,'26-27','常规赛','2026-12-10','第1半庄',?,?)`).run(id, status, JSON.stringify(seats))
  }
  async function call(path: string, method = 'GET', body?: unknown) {
    const parts = path.split('?')[0].split('/')
    const resource = parts[0] === 'schedule-draft' ? 'schedule' : parts[0]
    const id = resource === 'schedule' ? 'main' : parts[1]
    const version = id ? sql.prepare('select version from edit_versions where resource = ? and record_id = ?').get(resource, id)?.version ?? 0 : 0
    return onRequest({ env: { DB }, request: new Request(`https://example.com/api/${path}`, {
      method, headers: { Authorization: 'Bearer test', 'If-Match': String(version) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) })
  }
  const regular = (payload: any) => payload.stages.find((s: any) => s.name === '常规赛')
  async function board() {
    const response = await call('standings?season=26-27')
    expect(response.status).toBe(200)
    return regular((await response.json()).data)
  }
  return { sql, DB, seats, insertGame, call, board, regular }
}

describe('后台积分榜快照', () => {
  it('已有赛果首次生成快照；重复访问只读快照、不读取赛果或再次计算', async () => {
    const { DB, sql, insertGame, call } = setup()
    insertGame('g1', 'finished')
    const first = await call('standings?season=26-27')
    const payload = (await first.json()).data
    const saved = sql.prepare('select * from standings_snapshots').get()!
    expect(saved.rules_key).toBe(standingsRulesKey)
    const batch = vi.spyOn(DB, 'batch')
    const prepare = vi.spyOn(DB, 'prepare')
    const second = await call('standings?season=26-27')
    expect((await second.json()).data).toEqual(payload)
    expect(batch).not.toHaveBeenCalled()
    expect(prepare.mock.calls).toHaveLength(1)
    expect(prepare.mock.calls[0][0]).toContain('select payload from standings_snapshots')
  })

  it('计分、判罚、名次及未出场选手与原浏览器算法逐项一致', () => {
    const { seats, regular } = setup()
    const rows = [{ id: 'g', season: '26-27', stage: '常规赛', date: '2026-12-10', time: null, round: '第1半庄', status: 'finished' as const, seats }]
    const penalties = [{ id: 'p', season: '26-27', stage: '常规赛', date: '2026-12-10', target_type: 'player' as const, team: seats[0].team, player: seats[0].player, amount: -10, reason: '测试' }]
    const result = regular(buildStandingsSnapshot(rows, penalties))
    const games = rows.map(mapDbGame)
    const teamOrder = teams.teams.map((t) => t.name)
    const rosterIndex = new Map<string, number>()
    const pairs = roster.teams.flatMap((t) => t.roster.map((name, i) => {
      rosterIndex.set(name, i)
      return { team: t.name, name }
    }))
    expect(result.teamRows).toEqual(stageTeamBoard(games, penalties, '常规赛'))
    expect(result.playerRows).toEqual(computePlayerBoard(aggregatePlayerBoard(games, pairs, penalties), { teamOrder, rosterIndex }))
    expect(result.asOf).toBe('12月10日第1半庄终了时点')
  })

  it('录入、修改、退回、再次录入和删除赛果均在保存成功前同步快照', async () => {
    const { sql, seats, insertGame, call, board } = setup()
    insertGame('g1')
    expect((await call('games/g1/finish', 'POST', { seats })).status).toBe(200)
    let data = await board()
    expect(data.teamRows.find((t: any) => t.team === seats[0].team)).toMatchObject({ points: 62, games: 1 })
    const changed = seats.map((s, i) => ({ ...s, points: [40000, 30000, 20000, 10000][i], pt: [60, 10, -20, -50][i] }))
    expect((await call('games/g1', 'PUT', { seats: changed, date: '2026-12-11', round: '第2半庄' })).status).toBe(200)
    data = await board()
    expect(data.asOf).toBe('12月11日第2半庄终了时点')
    expect(data.teamRows.find((t: any) => t.team === seats[0].team).points).toBe(60)
    expect((await call('games/g1/unfinish', 'POST')).status).toBe(200)
    data = await board()
    expect(data.asOf).toBeNull()
    expect(data.teamRows.every((t: any) => t.points === 0 && t.games === 0)).toBe(true)
    expect((await call('games/g1/finish', 'POST', { seats })).status).toBe(200)
    expect((await call('games/g1', 'DELETE')).status).toBe(200)
    expect((await board()).teamRows.every((t: any) => t.games === 0)).toBe(true)
    expect(sql.prepare('select count(*) as count from games').get()!.count).toBe(0)
  })

  it('录入及修改队伍/选手判罚自动更新；队伍判罚不扣个人成绩', async () => {
    const { seats, call, board } = setup()
    const penalty = { season: '26-27', stage: '常规赛', date: '2026-12-10', target_type: 'team', team: seats[0].team, amount: -10, reason: '测试' }
    const added = await call('penalties', 'POST', penalty)
    expect(added.status).toBe(200)
    const { data: { id } } = await added.json()
    let data = await board()
    expect(data.teamRows.find((t: any) => t.team === penalty.team).points).toBe(-10)
    expect(data.playerRows.every((p: any) => p.points === 0)).toBe(true)
    expect((await call(`penalties/${id}`, 'PUT', { ...penalty, target_type: 'player', player: seats[0].player, amount: -20 })).status).toBe(200)
    data = await board()
    expect(data.teamRows.find((t: any) => t.team === penalty.team)).toMatchObject({ points: -20, penalty: -20 })
    expect(data.playerRows.find((p: any) => p.name === seats[0].player).points).toBe(-20)
  })

  it('修改阶段或赛季时，原榜单清除该赛果，不遗留积分', async () => {
    const { insertGame, call, board } = setup()
    insertGame('g1', 'finished')
    await board()
    expect((await call('games/g1', 'PUT', { stage: '半决赛' })).status).toBe(200)
    expect((await board()).teamRows.every((t: any) => t.games === 0)).toBe(true)
    expect((await call('games/g1', 'PUT', { stage: '常规赛', season: '25-26' })).status).toBe(200)
    expect((await board()).teamRows.every((t: any) => t.games === 0)).toBe(true)
  })

  it('发布赛程草稿修改已完赛记录的日期，或删除记录时，也同步快照', async () => {
    const { insertGame, call, board } = setup()
    insertGame('g1', 'finished')
    await board()
    const draft = (await (await call('schedule-draft')).json()).data
    draft.games[0].date = '2026-12-12'
    draft.games[0].round = '第3半庄'
    expect((await call('schedule-draft', 'PUT', draft)).status).toBe(200)
    expect((await call('schedule-draft/publish', 'POST')).status).toBe(200)
    expect((await board()).asOf).toBe('12月12日第3半庄终了时点')
    const next = (await (await call('schedule-draft')).json()).data
    next.games = []
    expect((await call('schedule-draft', 'PUT', next)).status).toBe(200)
    expect((await call('schedule-draft/publish', 'POST')).status).toBe(200)
    expect((await board()).asOf).toBeNull()
    expect((await board()).teamRows.every((t: any) => t.games === 0)).toBe(true)
  })

  it('快照写入失败时，赛果、判罚以及版本号全部回滚，并返回错误', async () => {
    const { sql, seats, insertGame, call, board } = setup()
    insertGame('g1')
    await board()
    const before = sql.prepare('select * from standings_snapshots').get()
    sql.exec("create trigger reject_snapshot before insert on standings_snapshots begin select raise(abort, 'test snapshot failure'); end")
    const failed = await call('games/g1/finish', 'POST', { seats })
    expect(failed.status).toBe(400)
    expect((await failed.json()).error.message).toContain('test snapshot failure')
    expect(sql.prepare('select status from games where id = ?').get('g1')!.status).toBe('upcoming')
    const penalty = await call('penalties', 'POST', { season: '26-27', stage: '常规赛', date: '2026-12-10', target_type: 'team', team: seats[0].team, amount: -10, reason: '测试' })
    expect(penalty.status).toBe(400)
    expect(sql.prepare('select count(*) as count from penalties').get()!.count).toBe(0)
    expect(sql.prepare('select version from standings_source').get()!.version).toBe(0)
    expect(sql.prepare('select * from standings_snapshots').get()).toEqual(before)
  })

  it('同时保存两场赛果时自动重算重试，旧快照不会覆盖新结果', async () => {
    const { sql, DB, seats, insertGame, regular } = setup()
    insertGame('g1')
    insertGame('g2')
    const save = (id: string) => commitStandings(DB, [DB.prepare("update games set status = 'finished' where id = ?1").bind(id)], { gameId: id, game: { status: 'finished' } })
    await Promise.all([save('g1'), save('g2')])
    const data = regular(await readStandings(DB))
    expect(data.teamRows.find((t: any) => t.team === seats[0].team)).toMatchObject({ points: 124, games: 2 })
    expect(sql.prepare('select source_version from standings_snapshots').get()!.source_version).toBe(2)
  })

  it('直接写入数据或规则版本改变后，首次读取自愈，随后继续只读', async () => {
    const { sql, DB, insertGame, regular } = setup()
    await readStandings(DB)
    insertGame('g1', 'finished')
    expect(regular(await readStandings(DB)).teamRows.some((t: any) => t.games === 1)).toBe(true)
    sql.exec("update standings_snapshots set rules_key = 'old-rules'")
    await readStandings(DB)
    expect(sql.prepare('select rules_key from standings_snapshots').get()!.rules_key).toBe(standingsRulesKey)
  })

  it('当前赛季以外的快照接口不误返回26-27成绩', async () => {
    const { call } = setup()
    expect((await call('standings?season=25-26')).status).toBe(400)
  })
})
