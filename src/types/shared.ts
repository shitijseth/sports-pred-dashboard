export interface BaseTeam {
  id: number
  name: string
  abbreviation: string
  city: string
  conference: string
  division: string
}

export interface BaseGame {
  id: number
  date: string
  home_team: BaseTeam
  visitor_team: BaseTeam
  home_team_score: number
  visitor_team_score: number
  season: number
  status: string
}

export interface BaseLiveGame {
  gameId: string
  startTimeUTC: string
  isGameActivated: boolean
  statusNum: number  // 1=not started, 2=in progress, 3=final
  period: number
  clock: string
  homeTeam: {
    id: number
    triCode: string
    score: number
    linescore: any[]
  }
  visitorTeam: {
    id: number
    triCode: string
    score: number
    linescore: any[]
  }
}

export interface GameState {
  quarter: number
  minutesInQuarter: number
  homeScore: number
  awayScore: number
  quarterScores?: number[]
  gameId?: string
}

export interface PredictionResult {
  homeTeam: string
  visitorTeam: string
  predictedFinalHomeScore: number
  predictedFinalAwayScore: number
  predictedTotal: number
  confidence: number
  modelSource?: 'xgboost' | 'pace-blend'
  rationale: {
    currentPace: number
    historicalAverage: number
    quarterFactors: string
    timeFactors: string
    scoreFactors: string
  }
}

export interface StatisticalData {
  mean: number
  standardDeviation: number
  oneStdRange: [number, number]
  twoStdRange: [number, number]
  threeStdRange: [number, number]
}

export interface MinuteData {
  minute: number
  points: number
}

export interface TeamStatsData {
  team_id: number
  games_played: number
  wins: number
  losses: number
  win_percentage: number
  points_per_game: number
  points_allowed_per_game: number
}
