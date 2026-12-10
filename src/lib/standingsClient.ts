import type { StandingsSnapshot } from './standingsSnapshot'

export async function loadStandings(season: string): Promise<StandingsSnapshot> {
  const response = await fetch(`${import.meta.env.BASE_URL}api/standings?season=${encodeURIComponent(season)}`, { cache: 'no-store' })
  const body = await response.json()
  if (!response.ok) throw new Error(body.error?.message ?? '加载积分榜失败')
  return body.data
}
