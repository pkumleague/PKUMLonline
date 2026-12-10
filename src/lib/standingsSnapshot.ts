import season from '../../data/season.json'
import teams from '../../data/teams.json'
import roster from '../../data/current_roster.json'
import { aggregatePlayerBoard } from './aggregate'
import { computePlayerBoard } from './standings'
import { stageTeamBoard } from './teamStandings'
import { mapDbGame, type DbGame } from './renderSchedule'
import { activeStageFromGames, standingsAsOf } from './renderStandings'
import type { Penalty } from './penalties'

// Bump the rules version when scoring/ranking logic changes. Roster/config changes
// invalidate snapshots automatically, including zero-game seeded players.
export const standingsRulesKey = JSON.stringify([1, season, teams, roster])
export const standingsSeason = season.season

export function buildStandingsSnapshot(rows: DbGame[], penalties: Penalty[]) {
  const games = rows.filter((g) => g.season === season.season && g.status === 'finished').map(mapDbGame)
  penalties = penalties.filter((p) => p.season === season.season)
  const teamOrder = teams.teams.map((t) => t.name)
  const rosterIndex = new Map<string, number>()
  const rosterPairs: { team: string; name: string }[] = []
  for (const t of roster.teams) t.roster.forEach((name, i) => {
    rosterIndex.set(name, i)
    rosterPairs.push({ team: t.name, name })
  })
  const stageNames = season.stages.map((s) => s.name)
  return {
    season: season.season,
    hasData: games.length > 0 || penalties.length > 0,
    activeStage: activeStageFromGames([...games, ...penalties], stageNames) ?? stageNames[0],
    stages: season.stages.map((stage) => {
      const stageGames = games.filter((g) => g.stage === stage.name)
      const stagePenalties = penalties.filter((p) => p.stage === stage.name)
      return {
        name: stage.name,
        teamRows: stageTeamBoard(games, penalties, stage.name),
        playerRows: computePlayerBoard(
          aggregatePlayerBoard(stageGames, stage.name === '常规赛' ? rosterPairs : undefined, stagePenalties),
          { teamOrder, rosterIndex },
        ),
        asOf: standingsAsOf(stageGames),
      }
    }),
  }
}

export type StandingsSnapshot = ReturnType<typeof buildStandingsSnapshot>
