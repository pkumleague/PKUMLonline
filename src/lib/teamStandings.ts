import teams from '../../data/teams.json'
import { aggregateTeamBoard, carryFrom, stageTeamTotals } from './aggregate'
import { computeTeamBoard } from './standings'
import type { Game } from './types'
import type { Penalty } from './penalties'

/** Website team board for one stage. Inputs belong to the same season. */
export function stageTeamBoard(games: Game[], penalties: Penalty[], stage: string) {
  const byStage = (name: string) => games.filter((game) => game.stage === name)
  const penaltiesFor = (name: string) => penalties.filter((penalty) => penalty.stage === name)
  const previousStage = stage === '半决赛' ? '常规赛' : '半决赛'
  const carry = stage === '常规赛' ? () => 0 : carryFrom(stageTeamTotals(byStage(previousStage), penaltiesFor(previousStage)))
  const teamNames = teams.teams.map((team) => team.name)
  return computeTeamBoard(
    aggregateTeamBoard(byStage(stage), carry, stage === '常规赛' ? teamNames : undefined, penaltiesFor(stage)),
    stage === '常规赛' ? 6 : stage === '半决赛' ? 4 : 0,
    teamNames,
  )
}
