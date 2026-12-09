export interface Penalty {
  id: string
  season: string
  stage: string
  date: string
  target_type: 'team' | 'player'
  team: string
  player: string | null
  amount: number
  reason: string
}

export function validatePenalty(value: any): string | null {
  if (!/^\d{2}-\d{2}$/.test(value.season ?? '')) return '赛季格式须为 26-27'
  if (!['常规赛', '半决赛', '决赛'].includes(value.stage)) return '请选择阶段'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.date ?? '') || !Number.isFinite(Date.parse(value.date)) || new Date(value.date).toISOString().slice(0, 10) !== value.date) return '请选择有效日期'
  if (!['team', 'player'].includes(value.target_type)) return '请选择判罚对象类型'
  if (typeof value.team !== 'string' || !value.team.trim()) return '请选择队伍'
  if (value.target_type === 'player' && (typeof value.player !== 'string' || !value.player.trim())) return '请选择选手'
  if (!Number.isSafeInteger(value.amount) || value.amount >= 0) return '判罚分数只可录入负整数'
  if (typeof value.reason !== 'string' || !value.reason.trim()) return '请填写判罚原因'
  return null
}
