import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { onRequest } from '../../functions/api/[[path]]'
import { testD1 } from './testing/d1'
import { editVersion } from './editGuard'
import roster from '../../data/current_roster.json'

const databases: DatabaseSync[] = []
afterEach(() => databases.splice(0).forEach((db) => db.close()))

function setup() {
  const sql = new DatabaseSync(':memory:')
  databases.push(sql)
  const directory = new URL('../../migrations/', import.meta.url)
  for (const name of readdirSync(directory).filter((n) => n.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(name, directory), 'utf8'))
  const DB = testD1(sql, 'admin')
  const seats = roster.teams.slice(0, 4).map((team, i) => ({
    seat: ['东', '南', '西', '北'][i], team: team.name, player: team.roster[0],
    points: [40000, 30000, 20000, 10000][i], rank: i + 1,
  }))
  const insertGame = (id: string) => sql.prepare("insert into games(id,season,stage,date,seats) values (?,'26-27','常规赛','2026-12-10',?)").run(id, JSON.stringify(seats))
  const version = (resource: string, id: string) => editVersion(DB, resource, id)
  async function call(path: string, method = 'GET', body?: unknown, expected?: number, role: string | null = 'admin') {
    return onRequest({ env: { DB: testD1(sql, role) }, request: new Request(`https://example.com/api/${path}`, {
      method, headers: { ...(role ? { Authorization: `Bearer ${role}` } : {}), ...(expected !== undefined ? { 'If-Match': String(expected) } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }) })
  }
  return { sql, seats, insertGame, version, call }
}

describe('多人编辑：仅接受有效版本的一次提交', () => {
  it('两个账号同时提交同一赛果，仅一个成功，另一个409；刷新后管理员可原子修改', async () => {
    const { sql, seats, insertGame, version, call } = setup()
    insertGame('g')
    const v = await version('games', 'g')
    const responses = await Promise.all([
      call('games/g/finish', 'POST', { seats }, v, 'admin'),
      call('games/g/finish', 'POST', { seats }, v, 'referee'),
    ])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    const conflict = await responses.find((r) => r.status === 409)!.json()
    expect(conflict.error.message).toContain('本次未保存')
    const latest = await version('games', 'g')
    expect((await call('games/g/finish', 'POST', { seats: seats.map((s) => ({ ...s, pt: 0 })) }, latest)).status).toBe(200)
    expect(sql.prepare('select status from games').get()!.status).toBe('finished')
  })

  it('不同赛果同时提交都成功，不以全站版本拒绝无关编辑', async () => {
    const { seats, insertGame, version, call } = setup()
    insertGame('a'); insertGame('b')
    const responses = await Promise.all([
      call('games/a/finish', 'POST', { seats }, await version('games', 'a')),
      call('games/b/finish', 'POST', { seats }, await version('games', 'b')),
    ])
    expect(responses.map((r) => r.status)).toEqual([200, 200])
  })

  it('逐局修改、回退删除及选手填写共用对局版本，旧页面不能继续操作', async () => {
    const { sql, insertGame, version, call } = setup()
    insertGame('g')
    const v = await version('games', 'g')
    expect((await call('games/g/rounds', 'PUT', { round: { id: 'r', order: 1, win_type: 'draw' } }, v)).status).toBe(200)
    expect((await call('rounds/r', 'PUT', { order: 2 }, v)).status).toBe(409)
    expect((await call('games/g/rounds?after=0', 'DELETE', undefined, v)).status).toBe(409)
    expect((await call('games/g/fill-players', 'POST', { seats: [] }, v)).status).toBe(409)
    expect((await call('games/g/assign', 'POST', { player: '甲' }, v)).status).toBe(409)
    expect(sql.prepare('select "order" from rounds').get()!.order).toBe(1)
    const refreshed = await version('games', 'g')
    expect((await call('games/g/rounds?after=0', 'DELETE', undefined, refreshed)).status).toBe(200)
    expect(sql.prepare('select count(*) as n from rounds').get()!.n).toBe(0)
  })

  it('两人填写同一场选手，后提交不会覆盖；删除与退回也检查版本', async () => {
    const { seats, insertGame, version, call } = setup()
    insertGame('g')
    const v = await version('games', 'g')
    expect((await call('games/g/fill-players', 'POST', { seats }, v, 'referee')).status).toBe(200)
    expect((await call('games/g/fill-players', 'POST', { seats }, v)).status).toBe(409)
    expect((await call('games/g', 'DELETE', undefined, v)).status).toBe(409)
    expect((await call('games/g/unfinish', 'POST', undefined, v)).status).toBe(409)
  })

  it('回退删除未命中记录也消耗版本，不能用同一旧版本提交两次', async () => {
    const { insertGame, version, call } = setup()
    insertGame('g')
    const v = await version('games', 'g')
    expect((await call('games/g/rounds?after=99', 'DELETE', undefined, v)).status).toBe(200)
    expect((await call('games/g/rounds?after=99', 'DELETE', undefined, v)).status).toBe(409)
  })

  it('判罚编辑拒绝旧版本，不重复扣分；缺少版本也拒绝写入', async () => {
    const { seats, version, call } = setup()
    const penalty = { season: '26-27', stage: '常规赛', date: '2026-12-10', target_type: 'team', team: seats[0].team, amount: -10, reason: '测试' }
    const { data: { id } } = await (await call('penalties', 'POST', penalty)).json()
    const v = await version('penalties', id)
    expect((await call(`penalties/${id}`, 'PUT', { ...penalty, amount: -20 }, v)).status).toBe(200)
    expect((await call(`penalties/${id}`, 'PUT', { ...penalty, amount: -30 }, v)).status).toBe(409)
    expect((await call(`penalties/${id}`, 'PUT', penalty)).status).toBe(409)
    const { data } = await (await call('penalties')).json()
    expect(data[0].amount).toBe(-20)
  })

  it('共享赛程草稿保存、发布、退出清理都拒绝旧页面，不能清除别人的改动', async () => {
    const { insertGame, version, call } = setup()
    insertGame('g')
    const old = await version('schedule', 'main')
    const { data } = await (await call('schedule-draft')).json()
    data.games[0].round = '第2半庄'
    expect((await call('schedule-draft', 'PUT', data, old)).status).toBe(200)
    expect((await call('schedule-draft', 'PUT', data, old)).status).toBe(409)
    expect((await call('schedule-draft/discard', 'POST', undefined, old)).status).toBe(409)
    expect((await call('schedule-draft/publish', 'POST', undefined, old)).status).toBe(409)
    expect((await call('schedule-draft/publish', 'POST', undefined, await version('schedule', 'main'))).status).toBe(200)
  })

  it('管理员可手动重建榜单，不修改原始数据，裁判和未登录者无权重建', async () => {
    const { sql, seats, insertGame, version, call } = setup()
    insertGame('g')
    await call('games/g/finish', 'POST', { seats }, await version('games', 'g'))
    const before = sql.prepare('select * from games').all()
    sql.exec("update standings_snapshots set payload = '{}'")
    expect((await call('standings/rebuild', 'POST', undefined, undefined, 'referee')).status).toBe(403)
    expect((await call('standings/rebuild', 'POST', undefined, undefined, null)).status).toBe(401)
    expect((await call('standings/rebuild', 'POST')).status).toBe(200)
    expect(sql.prepare('select * from games').all()).toEqual(before)
    const snapshot = JSON.parse(String(sql.prepare('select payload from standings_snapshots').get()!.payload))
    expect(snapshot.stages[0].teamRows.some((t: any) => t.games === 1)).toBe(true)
  })

  it('修改已完赛赛果的榜单写入失败，原赛果仍是finished且分数不变', async () => {
    const { sql, seats, insertGame, version, call } = setup()
    insertGame('g')
    await call('games/g/finish', 'POST', { seats }, await version('games', 'g'))
    const before = sql.prepare('select * from games').get()
    const v = await version('games', 'g')
    sql.exec("create trigger fail_rebuild before insert on standings_snapshots begin select raise(abort, 'test failure'); end")
    expect((await call('games/g/finish', 'POST', { seats: seats.map((s) => ({ ...s, pt: 0 })) }, v)).status).toBe(400)
    expect(sql.prepare('select * from games').get()).toEqual(before)
    expect(await version('games', 'g')).toBe(v)
  })
})
