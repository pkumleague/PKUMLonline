import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { onRequest } from '../../functions/api/[[path]]'
import { validatePenalty } from './penalties'
import { aggregatePlayerBoard, aggregateTeamBoard, carryFrom, stageTeamTotals } from './aggregate'
import { renderTeamTable } from './renderStandings'
import { computeTeamBoard } from './standings'
import type { Penalty } from './penalties'

const record: Penalty = { id: 'p1', season: '26-27', stage: '常规赛', date: '2026-12-09', target_type: 'team', team: '海盗', player: null, amount: -10, reason: '迟到' }
const databases: DatabaseSync[] = []
afterEach(() => { databases.splice(0).forEach((db) => db.close()) })

function api(role: string | null) {
  const db = new DatabaseSync(':memory:')
  databases.push(db)
  db.exec(readFileSync(new URL('../../migrations/0005_penalties.sql', import.meta.url), 'utf8'))
  const env = { DB: { prepare(sql: string) {
    let values: any[] = []
    const statement = {
      bind(...args: any[]) { values = args; return statement },
      async first() {
        if (sql.includes('join profiles')) return role ? { id: 'tester', role, email: 'test@example.com' } : null
        return db.prepare(sql).get(...values) ?? null
      },
      async all() { return { results: db.prepare(sql).all(...values) } },
      async run() { return db.prepare(sql).run(...values) },
    }
    return statement
  } } }
  return async (method: string, body?: unknown, id?: string) => onRequest({ env, request: new Request(`https://example.com/api/penalties${id ? '/' + id : ''}`, {
    method, headers: role ? { Authorization: 'Bearer test' } : {},
    ...(body ? { body: JSON.stringify(body) } : {}),
  }) })
}

describe('判罚校验和权限', () => {
  it.each([0, 5, -0.5, '-10', NaN, Infinity])('拒绝非负整数扣分 %s', (amount) => {
    expect(validatePenalty({ ...record, amount })).toBe('判罚分数只可录入负整数')
  })
  it('拒绝空原因与非法日期', () => {
    expect(validatePenalty({ ...record, reason: ' ' })).not.toBeNull()
    expect(validatePenalty({ ...record, date: '2026-02-30' })).not.toBeNull()
  })
  it('未登录可以查阅，但不能录入', async () => {
    const request = api(null)
    expect((await request('GET')).status).toBe(200)
    expect((await request('POST', record)).status).toBe(401)
  })
  it('裁判可以新增，但不能编辑；管理员可编辑且不重复追加', async () => {
    const referee = api('referee')
    const created = await referee('POST', record)
    expect(created.status).toBe(200)
    const { data: { id } } = await created.json()
    expect((await referee('PUT', { ...record, amount: -20 }, id)).status).toBe(403)
    const admin = api('admin')
    const saved = await admin('POST', record)
    const { data } = await saved.json()
    expect((await admin('PUT', { ...record, amount: -30 }, data.id)).status).toBe(200)
    const list = await (await admin('GET')).json()
    expect(list.data).toHaveLength(1)
    expect(list.data[0].amount).toBe(-30)
  })
  it('服务器拒绝非负扣分和不属于队伍的选手', async () => {
    const request = api('admin')
    expect((await request('POST', { ...record, amount: 1 })).status).toBe(400)
    expect((await request('POST', { ...record, target_type: 'player', player: '不存在' })).status).toBe(400)
    expect((await (await request('GET')).json()).data).toHaveLength(0)
  })
  it('队长不能新增或修改', async () => {
    const request = api('captain')
    expect((await request('POST', record)).status).toBe(403)
    expect((await request('PUT', record, 'p1')).status).toBe(403)
  })
})

describe('统一判罚计分', () => {
  const penalties: Penalty[] = [record, { ...record, id: 'p2', target_type: 'player', player: '甲', amount: -20 }]
  it('队伍判罚与所有选手判罚合计；不改变素点及出场次数', () => {
    const team = aggregateTeamBoard([], undefined, ['海盗'], penalties)[0]
    expect(team).toMatchObject({ stagePoints: -30, stageRaw: 0, penalty: -30 })
    const player = aggregatePlayerBoard([], [{ team: '海盗', name: '甲' }], penalties)[0]
    expect(player).toMatchObject({ points: -20, rawPoints: 0, penalty: -20, wins: { '1': 0, '2': 0, '3': 0, '4': 0 } })
    expect(carryFrom(stageTeamTotals([], penalties))('海盗')).toBe(-15)
  })
  it('判罚按调用方筛选的赛季阶段计分', () => {
    const all = [...penalties, { ...record, id: 'p3', season: '25-26', amount: -100 }, { ...record, id: 'p4', stage: '决赛', amount: -200 }]
    const selected = all.filter((p) => p.season === '26-27' && p.stage === '常规赛')
    expect(aggregateTeamBoard([], undefined, undefined, selected)[0].stagePoints).toBe(-30)
  })
  it('队伍表判罚为零留空，非零使用红色加粗样式与差列宽', () => {
    const rows = computeTeamBoard(aggregateTeamBoard([], undefined, ['海盗', '火山'], penalties), 6)
    const html = renderTeamTable('常规赛', rows, [], 48)
    expect(html).toContain('<th class="col-diff">判罚</th>')
    expect(html).toContain('<td class="num col-diff penalty">-30</td>')
    expect(html).toContain('<td class="num col-diff penalty"></td>')
  })
})
