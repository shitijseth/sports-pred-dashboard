import type { BaseTeam, BaseGame, BaseLiveGame } from './shared'

export interface Team extends BaseTeam {
  // NFL-specific fields can be added here if needed
}

export interface Game extends BaseGame {
  home_team: Team
  visitor_team: Team
}

export interface LiveGame extends BaseLiveGame {
  // NFL-specific live game fields can be added here if needed
}

export interface TeamStats {
  team_id: number
  games_played: number
  wins: number
  losses: number
  win_percentage: number
  points_per_game: number
  points_allowed_per_game: number
}
