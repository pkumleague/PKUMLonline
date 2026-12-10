import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { initialLiveState } from './live'
import { stageTeamBoard } from './teamStandings'
import { formatPt } from './standings'
import type { Game } from './types'
import type { Penalty } from './penalties'

const source = readFileSync(new URL('../pages/live-overlay.astro', import.meta.url), 'utf8')
function overlayFunction(name: string) {
  const start = source.search(new RegExp(`      (?:async )?function ${name}\\(`))
  const tail = source.slice(start + 1)
  const next = tail.search(/\n      (?:async )?function /)
  return source.slice(start, start + 1 + next)
}
function classes() {
  const values = new Set<string>()
  return {
    add: (...names: string[]) => names.forEach((name) => values.add(name)),
    remove: (...names: string[]) => names.forEach((name) => values.delete(name)),
    toggle: (name: string, on: boolean) => on ? values.add(name) : values.delete(name),
    contains: (name: string) => values.has(name),
  }
}
afterEach(() => { vi.useRealTimers() })

describe('直播初始显示', () => {
  it('无放送记录时从赛程生成四家 25000 点的初始状态', async () => {
    const game = { stage: '常规赛', seats: [{ team: '海盗', player: '甲' }] }
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: null, revision: 0 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: game }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ data: null, revision: 0 }) })
    const render = vi.fn()
    const overlayClasses = classes()
    const context = vm.createContext({
      fetch, render, AbortController, Date, initialLiveState,
      window: { setTimeout, clearTimeout }, apiBase: '/', gameId: 'g1',
      overlay: { classList: overlayClasses }, connectionWarning: { classList: classes() },
      bootstrapState: null, remoteState: null, remoteRevision: 0,
      lastRemoteSuccessAt: Date.now(),
    })
    vm.runInContext(overlayFunction('refreshRemoteState'), context)
    await vm.runInContext('refreshRemoteState()', context)
    expect(context.remoteState).toMatchObject({ game, rounds: [], currentWaits: [[], [], [], []], showTeamPoints: false })
    expect(render).toHaveBeenCalledOnce()
    expect(overlayClasses.contains('is-empty')).toBe(false)
    await vm.runInContext('refreshRemoteState()', context)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('已有远端状态时直接显示原状态，不覆盖为初始状态', async () => {
    const saved = { rounds: [{ order: 1 }], showTeamPoints: true }
    const render = vi.fn()
    const context = vm.createContext({
      fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: saved, revision: 3 }) }),
      render, AbortController, Date, initialLiveState,
      window: { setTimeout, clearTimeout }, apiBase: '/', gameId: 'g1',
      connectionWarning: { classList: classes() }, lastRemoteSuccessAt: Date.now(),
      remoteState: null, remoteRevision: 0, bootstrapState: null, readyAckRevision: 0,
      scheduleRevisionAcknowledgement: vi.fn(), acknowledgeRevision: vi.fn(),
    })
    vm.runInContext(overlayFunction('refreshRemoteState'), context)
    await vm.runInContext('refreshRemoteState()', context)
    expect(context.remoteState).toBe(saved)
    expect(context.remoteRevision).toBe(3)
    expect(context.bootstrapState).toBeNull()
  })
})

describe('队伍积分显示', () => {
  it('复用网站阶段榜单：阶段积分、判罚和持越结果一致', () => {
    const seats = ['海盗', '格斗', '樱花', '火山'].map((team, i) => ({
      seat: ['东', '南', '西', '北'][i], team, name: `选手${i}`, points: [40000, 30000, 20000, 10000][i],
    }))
    const games: Game[] = [
      { stage: '常规赛', date: '2026-12-09', status: 'finished', seats },
      { stage: '半决赛', date: '2026-12-10', status: 'finished', seats },
    ]
    const penalties: Penalty[] = [{ id: 'p1', season: '26-27', stage: '常规赛', date: '2026-12-09', target_type: 'team', team: '海盗', player: null, amount: -20, reason: '测试' }]
    expect(stageTeamBoard(games, penalties, '常规赛').find((row) => row.team === '海盗')).toMatchObject({ points: 40, rank: 1 })
    expect(stageTeamBoard(games, penalties, '半决赛').find((row) => row.team === '海盗')).toMatchObject({ points: 80, carry: 20, stagePoints: 60, rank: 1 })
  })

  it('以原节点切换，500ms 后显示队伍pt与排名，重复状态不重播动画', () => {
    vi.useFakeTimers()
    const seats = ['海盗', '格斗', '樱花', '火山'].map((team) => ({ team }))
    const labels = seats.map(() => ({ textContent: '' }))
    const cards = seats.map((_, i) => ({ classList: classes(), querySelector: () => labels[i] }))
    const context = vm.createContext({
      window: { setTimeout, clearTimeout }, board: { querySelectorAll: () => cards },
      teamPointsKey: '', teamPointsRun: 0, teamPointsTimers: [], formatPt,
      playerCardKey: (seat: { team: string }) => seat.team,
      state: { showTeamPoints: false }, seats,
    })
    vm.runInContext(overlayFunction('syncTeamPoints'), context)
    vm.runInContext('syncTeamPoints(state, seats)', context)
    context.state = { showTeamPoints: true, teamStandings: seats.map((seat, i) => ({ team: seat.team, points: i === 3 ? -123 : 24, rank: i === 3 ? 10 : i + 1 })) }
    vm.runInContext('syncTeamPoints(state, seats)', context)
    expect(cards[0].classList.contains('team-points-mode')).toBe(false)
    expect(cards[0].classList.contains('team-points-exit')).toBe(true)
    vi.advanceTimersByTime(500)
    expect(labels[1].textContent).toBe('24.0pt\u00a02位')
    expect(labels[3].textContent).toBe('-123.0pt\u00a010位')
    expect(cards[0].classList.contains('team-points-mode')).toBe(true)
    vi.advanceTimersByTime(500)
    const run = context.teamPointsRun
    vm.runInContext('syncTeamPoints(state, seats)', context)
    expect(context.teamPointsRun).toBe(run)
    expect(cards[0].classList.contains('team-points-enter')).toBe(false)
    context.state = { showTeamPoints: false }
    vm.runInContext('syncTeamPoints(state, seats)', context)
    vi.advanceTimersByTime(1000)
    expect(cards[0].classList.contains('team-points-mode')).toBe(false)
  })

  it('快速来回切换时，旧定时器不会覆盖最终模式', () => {
    vi.useFakeTimers()
    const card = { classList: classes(), querySelector: () => ({ textContent: '' }) }
    const context = vm.createContext({
      window: { setTimeout, clearTimeout }, board: { querySelectorAll: () => [card] },
      teamPointsKey: '', teamPointsRun: 0, teamPointsTimers: [], formatPt,
      playerCardKey: () => '海盗',
    })
    vm.runInContext(overlayFunction('syncTeamPoints'), context)
    vm.runInContext("syncTeamPoints({showTeamPoints:false}, [{team:'海盗'}]); syncTeamPoints({showTeamPoints:true}, [{team:'海盗'}])", context)
    vi.advanceTimersByTime(100)
    vm.runInContext("syncTeamPoints({showTeamPoints:false}, [{team:'海盗'}])", context)
    vi.advanceTimersByTime(1000)
    expect(card.classList.contains('team-points-mode')).toBe(false)
    expect(card.classList.contains('team-points-enter')).toBe(false)
  })

  it('仅切换队伍pt时不打断正在进行的牌局结算或上方局面更新', () => {
    const scores = [26000, 25000, 25000, 24000]
    const round = { wind: '东', number: 2, honba: 0 }
    const seats = [{ team: '海盗' }]
    const state = { game: { seats }, currentWaits: [[], [], [], []], currentDora: [], showTeamPoints: true }
    const cancelScoreAnimation = vi.fn()
    const cancelTopTransition = vi.fn()
    const syncTeamPoints = vi.fn()
    const context = vm.createContext({
      readState: () => state, overlay: { classList: classes() },
      replayGame: () => ({ current: { round, scores, settled: 1 } }),
      maybePlaySummary: vi.fn(), dealerSeat: () => 1,
      playerCardKey: (seat: { team: string }) => seat.team,
      lastText: JSON.stringify({ scores, seats: ['海盗'], dealer: 1, round, waits: state.currentWaits, dora: [], currentOrder: 2 }),
      animationTargetScores: scores, cancelScoreAnimation, cancelTopTransition, syncTeamPoints, syncRiichi: vi.fn(), syncTeamTable: vi.fn(),
    })
    vm.runInContext(overlayFunction('render'), context)
    vm.runInContext('render()', context)
    expect(syncTeamPoints).toHaveBeenCalledOnce()
    expect(cancelScoreAnimation).not.toHaveBeenCalled()
    expect(cancelTopTransition).not.toHaveBeenCalled()
  })

  it('立直标记仅更新对应听牌框样式，取消或下一局时恢复', () => {
    const waits = Array.from({ length: 4 }, () => ({ classList: classes() }))
    const cards = waits.map((wait) => ({ querySelector: () => wait }))
    const context = vm.createContext({ board: { querySelectorAll: () => cards } })
    vm.runInContext(overlayFunction('syncRiichi'), context)
    vm.runInContext('syncRiichi({currentRiichi:[true,false,true,false]})', context)
    expect(waits.map((wait) => wait.classList.contains('is-riichi'))).toEqual([true, false, true, false])
    vm.runInContext('syncRiichi({currentRiichi:[false,false,true,false]})', context)
    expect(waits[0].classList.contains('is-riichi')).toBe(false)
    vm.runInContext('syncRiichi({currentRiichi:[false,false,false,false]})', context)
    expect(waits.some((wait) => wait.classList.contains('is-riichi'))).toBe(false)
  })
})

describe('左侧阶段队伍积分表', () => {
  function harness() {
    class Node {
      children: Node[] = []
      dataset: Record<string, string> = {}
      textContent = ''
      parent: Node | null = null
      append(...nodes: Node[]) { nodes.forEach((node) => { node.parent = this; this.children.push(node) }) }
      insertBefore(node: Node, before: Node | null) {
        node.remove()
        node.parent = this
        const index = before ? this.children.indexOf(before) : this.children.length
        this.children.splice(index, 0, node)
      }
      remove() {
        if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
        this.parent = null
      }
    }
    const list = new Node()
    const panel = { classList: classes(), setAttribute: vi.fn() }
    const createElement = vi.fn(() => new Node())
    const context = vm.createContext({
      teamTableKey: '', teamTableList: list, teamTablePanel: panel,
      document: { createElement }, formatPt,
    })
    vm.runInContext(overlayFunction('syncTeamTable'), context)
    const update = (state: unknown) => {
      context.state = state
      vm.runInContext('syncTeamTable(state)', context)
    }
    return { list, panel, createElement, update }
  }

  const standings = Array.from({ length: 10 }, (_, i) => ({ team: `队伍${i + 1}`, rank: i + 1, points: 24 - i * 10 }))

  it('新直播与旧状态均默认隐藏，不创建不必要的队伍行', () => {
    expect(initialLiveState('g1', {}).showTeamTable).toBe(false)
    const { panel, list, update } = harness()
    update({ teamStandings: standings })
    expect(panel.classList.contains('visible')).toBe(false)
    expect(list.children).toHaveLength(0)
  })

  it('按阶段榜单显示全部10/6/4队，只有位次、队名、pt三列', () => {
    const { panel, list, update } = harness()
    for (const count of [10, 6, 4]) {
      update({ showTeamTable: true, teamStandings: standings.slice(0, count).reverse() })
      expect(list.children).toHaveLength(count)
      expect(list.children[0].children.map((cell) => cell.textContent)).toEqual(['1', '队伍1', '24.0'])
      expect(list.children.every((row) => row.children.length === 3)).toBe(true)
      expect(panel.classList.contains('visible')).toBe(true)
    }
  })

  it('重复放送不重建行，分数更新保留原节点，隐藏时保留行以完成淡出', () => {
    const { panel, list, createElement, update } = harness()
    update({ showTeamTable: true, teamStandings: standings })
    const row = list.children[0]
    const cells = [...row.children]
    const creations = createElement.mock.calls.length
    update({ showTeamTable: true, teamStandings: standings, updatedAt: 'new timestamp', showTeamPoints: true })
    expect(createElement).toHaveBeenCalledTimes(creations)
    const changed = standings.map((standing, i) => i === 0 ? { ...standing, points: -12.5 } : standing)
    update({ showTeamTable: true, teamStandings: changed })
    expect(list.children[0]).toBe(row)
    expect(row.children).toEqual(cells)
    expect(row.children[2].textContent).toBe('-12.5')
    update({ showTeamTable: false, teamStandings: changed, showTeamPoints: true })
    expect(panel.classList.contains('visible')).toBe(false)
    expect(list.children[0]).toBe(row)
  })
})
