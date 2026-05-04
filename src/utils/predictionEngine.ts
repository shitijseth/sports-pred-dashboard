import type { PredictionResult, GameState } from '../types/shared'
import type { SportConfig } from '../config/nbaConfig'

interface PredictionParams {
  gameState: GameState
  homeTeamName: string
  visitorTeamName: string
  historicalMean: number
  sportConfig: SportConfig
}

export function makePrediction(params: PredictionParams): PredictionResult {
  const { gameState, homeTeamName, visitorTeamName, historicalMean, sportConfig } = params

  const currentTotal = gameState.homeScore + gameState.awayScore
  const quarterProgress = (gameState.quarter - 1) + (gameState.minutesInQuarter / sportConfig.minutesPerQuarter)
  const gameProgress = quarterProgress / sportConfig.quartersPerGame
  const currentPace = gameProgress > 0 ? currentTotal / gameProgress : 0

  let predictedRemaining = 0
  if (gameProgress < 1.0) {
    const remainingProgress = 1.0 - gameProgress
    const adjustedPace = (currentPace * 0.7) + (historicalMean * 0.3)
    predictedRemaining = adjustedPace * remainingProgress
  }

  const predictedTotal = currentTotal + predictedRemaining
  const currentHomePct = currentTotal > 0 ? gameState.homeScore / currentTotal : 0.52
  const homeAdvantage = 0.02
  const finalHomePct = Math.max(0.4, Math.min(0.6, currentHomePct + homeAdvantage))
  const predictedFinalHomeScore = Math.round(predictedTotal * finalHomePct)
  const predictedFinalAwayScore = Math.round(predictedTotal * (1 - finalHomePct))

  const quarterFactors = sportConfig.quarterFactors
  const currentQuarterIndex = Math.min(gameState.quarter - 1, quarterFactors.length - 1)

  return {
    homeTeam: homeTeamName,
    visitorTeam: visitorTeamName,
    predictedFinalHomeScore,
    predictedFinalAwayScore,
    predictedTotal: Math.round(predictedTotal),
    confidence: Math.min(0.95, 0.6 + (gameProgress * 0.3)),
    rationale: {
      currentPace: Math.round(currentPace),
      historicalAverage: Math.round(historicalMean),
      quarterFactors: `${sportConfig.periodAbbrev}${gameState.quarter} typically ${(quarterFactors[currentQuarterIndex] * 100 - 100).toFixed(0)}% vs average`,
      timeFactors: `${(gameProgress * 100).toFixed(1)}% complete, ${((1 - gameProgress) * sportConfig.totalGameMinutes).toFixed(1)} mins remaining`,
      scoreFactors: `Current total: ${currentTotal}, Home ${gameState.homeScore}-${gameState.awayScore} Away`
    }
  }
}
