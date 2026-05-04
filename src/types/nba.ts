import type { BaseTeam, BaseGame, BaseLiveGame } from './shared'

export interface Team extends BaseTeam {
  // NBA-specific fields can be added here if needed
}

export interface Player {
  id: number
  first_name: string
  last_name: string
  position: string
  height_feet?: number
  height_inches?: number
  weight_pounds?: number
  team: Team
}

export interface Game extends BaseGame {
  home_team: Team
  visitor_team: Team
}

export interface LiveGame extends BaseLiveGame {
  // NBA-specific live game fields can be added here if needed
}

export interface GameStats {
  game: Game
  player: Player
  team: Team
  min: string
  fgm: number
  fga: number
  fg3m: number
  fg3a: number
  ftm: number
  fta: number
  oreb: number
  dreb: number
  reb: number
  ast: number
  stl: number
  blk: number
  turnover: number
  pf: number
  pts: number
  fg_pct: number
  fg3_pct: number
  ft_pct: number
}

export interface TeamStats {
  team_id: number
  games_played: number
  wins: number
  losses: number
  win_percentage: number
  points_per_game: number
  points_allowed_per_game: number
  field_goal_percentage: number
  three_point_percentage: number
  free_throw_percentage: number
}

export interface PredictionInput {
  home_team_id: number
  visitor_team_id: number
  season: number
  game_date?: string
}