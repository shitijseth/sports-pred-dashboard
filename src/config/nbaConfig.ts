import type { Team } from '../types/nba'
import { NBA_TEAMS } from '../constants/nbaTeams'

export interface SportConfig {
  name: string
  icon: string
  teams: Team[] | any[]

  // Game structure
  quartersPerGame: number
  minutesPerQuarter: number
  totalGameMinutes: number

  // Scoring
  averageGameTotal: number
  typicalScoreRange: [number, number]
  quarterFactors: number[]

  // API
  espnSportPath: string
  seasonStartMonth: number
  seasonEndMonth: number

  // UI
  primaryColor: string
  accentColor: string

  // Labels
  periodLabel: string
  periodAbbrev: string
}

export const NBA_CONFIG: SportConfig = {
  name: 'NBA',
  icon: '🏀',
  teams: NBA_TEAMS,

  // Game structure
  quartersPerGame: 4,
  minutesPerQuarter: 12,
  totalGameMinutes: 48,

  // Scoring
  averageGameTotal: 220,
  typicalScoreRange: [180, 260],
  quarterFactors: [1.0, 0.95, 1.05, 1.1],

  // API
  espnSportPath: 'basketball/nba',
  seasonStartMonth: 10,  // October
  seasonEndMonth: 6,     // June

  // UI
  primaryColor: '#5b8def',
  accentColor: '#8b5cf6',

  // Labels
  periodLabel: 'Quarter',
  periodAbbrev: 'Q'
}
