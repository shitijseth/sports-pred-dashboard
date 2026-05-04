/**
 * Type definitions for play-by-play data storage
 */

export interface GameMinuteData {
  d: string;        // date (YYYY-MM-DD)
  s: string;        // season (2024-25)
  h: string;        // home team code (IND)
  a: string;        // away team code (GS)
  hs: number;       // home final score
  as: number;       // away final score
  m: number[];      // 48-element array of points per minute
}

export interface SeasonMetadata {
  season: string;
  games: number;
  startDate: string;
  endDate: string;
}

export interface PlayByPlayData {
  version: string;
  lastUpdated: string;
  metadata: {
    totalGames: number;
    seasons: SeasonMetadata[];
  };
  games: Record<string, GameMinuteData>;
}

export interface FetchProgress {
  stage: 'initializing' | 'fetching' | 'processing' | 'saving' | 'complete' | 'error';
  current: number;
  total: number;
  percent: number;
  estimatedTimeRemaining: number; // seconds
  currentSeason?: string;
  failedGames: number;
  message?: string;
}

export interface AggregatedMinuteStats {
  minute: number;
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  samples: number;
  percentiles: {
    p25: number;
    p50: number;
    p75: number;
  };
}
