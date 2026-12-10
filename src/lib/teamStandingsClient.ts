import { loadStandings } from './standingsClient'

export async function loadStageTeamBoard(season: string, stage: string) {
  const snapshot = await loadStandings(season)
  return snapshot.stages.find((item) => item.name === stage)?.teamRows ?? []
}
