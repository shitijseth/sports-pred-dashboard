import { NFL_TEAMS } from '../constants/nflTeams'
import type { SportConfig } from './nbaConfig'

export const NFL_CONFIG: SportConfig = {
  name: 'NFL',
  icon: '🏈',
  teams: NFL_TEAMS,

  // Game structure
  quartersPerGame: 4,
  minutesPerQuarter: 15,
  totalGameMinutes: 60,

  // Scoring
  averageGameTotal: 45,
  typicalScoreRange: [30, 60],
  quarterFactors: [1.0, 1.0, 0.95, 1.05],

  // API
  espnSportPath: 'football/nfl',
  seasonStartMonth: 9,   // September
  seasonEndMonth: 2,     // February

  // UI
  primaryColor: '#ef4444',
  accentColor: '#f59e0b',

  // Labels
  periodLabel: 'Quarter',
  periodAbbrev: 'Q'
}
