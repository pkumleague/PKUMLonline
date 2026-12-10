import { supabase } from './supabase'
import { loadPenalties } from './penaltiesClient'
import { mapDbGame } from './renderSchedule'
import { stageTeamBoard } from './teamStandings'

export async function loadStageTeamBoard(season: string, stage: string) {
  const [{ data, error }, penalties] = await Promise.all([
    supabase.from('games').select('*').eq('status', 'finished').eq('season', season),
    loadPenalties(season),
  ])
  if (error) throw new Error(error.message)
  return stageTeamBoard((data ?? []).map(mapDbGame), penalties, stage)
}
