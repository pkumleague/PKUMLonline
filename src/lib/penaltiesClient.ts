import { supabase } from './supabase'
import type { Penalty } from './penalties'

export async function loadPenalties(season: string): Promise<Penalty[]> {
  const { data, error } = await supabase.from('penalties').select('*').eq('season', season)
  if (error) throw new Error('加载判罚失败：' + error.message)
  return data ?? []
}
