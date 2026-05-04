/**
 * Service to fetch and aggregate play-by-play data from all historical games
 */

import axios from 'axios'
import type { Game } from '../types/nba'
import type { PlayByPlayData, GameMinuteData, FetchProgress, SeasonMetadata } from '../types/playByPlay'
import { PlayByPlayStorage } from './playByPlayStorage'
import { nbaApi } from './nbaApi'

export class PlayByPlayAggregator {
  private static progressCallback: ((progress: FetchProgress) => void) | null = null
  private static abortController: AbortController | null = null

  /**
   * Fetch play-by-play data for all games and save to cache
   */
  static async fetchAndCache(
    onProgress?: (progress: FetchProgress) => void
  ): Promise<PlayByPlayData | null> {
    this.progressCallback = onProgress || null
    this.abortController = new AbortController()

    try {
      this.updateProgress({
        stage: 'initializing',
        current: 0,
        total: 0,
        percent: 0,
        estimatedTimeRemaining: 0,
        failedGames: 0,
        message: 'Loading game list...'
      })

      // Fetch all historical games from the past 3 seasons
      const seasons = [
        { year: 2024, name: '2024-25', startDate: '2024-10-22', endDate: '2025-04-13' },
        { year: 2023, name: '2023-24', startDate: '2023-10-24', endDate: '2024-04-14' },
        { year: 2022, name: '2022-23', startDate: '2022-10-18', endDate: '2023-04-09' }
      ]

      const allGames: Game[] = []
      const seasonMetadata: SeasonMetadata[] = []

      // Fetch games for each season
      for (const season of seasons) {
        console.log(`Fetching games for ${season.name} season...`)

        const response = await nbaApi.getGames(season.year, 1, 2000)
        const seasonGames = response.data.filter(g => g.home_team_score > 0 && g.visitor_team_score > 0)

        allGames.push(...seasonGames)
        seasonMetadata.push({
          season: season.name,
          games: seasonGames.length,
          startDate: season.startDate,
          endDate: season.endDate
        })

        console.log(`✅ Loaded ${seasonGames.length} games from ${season.name} season`)
      }

      console.log(`Total games to process: ${allGames.length}`)

      this.updateProgress({
        stage: 'fetching',
        current: 0,
        total: allGames.length,
        percent: 0,
        estimatedTimeRemaining: 0,
        failedGames: 0,
        message: `Fetching play-by-play for ${allGames.length} games...`
      })

      // Fetch play-by-play for all games
      const gamesData: Record<string, GameMinuteData> = {}
      let processedCount = 0
      let failedCount = 0
      const startTime = Date.now()

      // Process in batches to avoid overwhelming the API
      const BATCH_SIZE = 50
      const BATCH_DELAY = 2000 // 2 seconds between batches
      const GAME_DELAY = 100 // 100ms between games

      for (let i = 0; i < allGames.length; i += BATCH_SIZE) {
        // Check if aborted
        if (this.abortController.signal.aborted) {
          console.log('⚠️ Fetch aborted by user')
          return null
        }

        const batch = allGames.slice(i, i + BATCH_SIZE)
        console.log(`Processing batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(allGames.length / BATCH_SIZE)}`)

        for (const game of batch) {
          try {
            // Fetch play-by-play
            const playByPlay = await nbaApi.getPlayByPlay(String(game.id))

            if (playByPlay.length > 0) {
              // Store game data in compact format
              gamesData[String(game.id)] = {
                d: game.date,
                s: game.season === 2024 ? '2024-25' : game.season === 2023 ? '2023-24' : '2022-23',
                h: game.home_team.abbreviation,
                a: game.visitor_team.abbreviation,
                hs: game.home_team_score,
                as: game.visitor_team_score,
                m: playByPlay.map(p => p.points)
              }
            } else {
              console.warn(`No play-by-play data for game ${game.id}`)
              failedCount++
            }

            processedCount++

            // Update progress
            const elapsed = (Date.now() - startTime) / 1000
            const gamesPerSecond = processedCount / elapsed
            const remaining = allGames.length - processedCount
            const estimatedTimeRemaining = Math.round(remaining / gamesPerSecond)

            this.updateProgress({
              stage: 'fetching',
              current: processedCount,
              total: allGames.length,
              percent: Math.round((processedCount / allGames.length) * 100),
              estimatedTimeRemaining,
              currentSeason: game.season === 2024 ? '2024-25' : game.season === 2023 ? '2023-24' : '2022-23',
              failedGames: failedCount,
              message: `Processing game ${processedCount}/${allGames.length}...`
            })

            // Delay between games
            await new Promise(resolve => setTimeout(resolve, GAME_DELAY))

          } catch (error) {
            console.error(`Error fetching game ${game.id}:`, error)
            failedCount++
          }
        }

        // Delay between batches
        if (i + BATCH_SIZE < allGames.length) {
          console.log(`Waiting ${BATCH_DELAY}ms before next batch...`)
          await new Promise(resolve => setTimeout(resolve, BATCH_DELAY))
        }
      }

      // Create final data structure
      this.updateProgress({
        stage: 'processing',
        current: processedCount,
        total: allGames.length,
        percent: 100,
        estimatedTimeRemaining: 0,
        failedGames: failedCount,
        message: 'Processing data...'
      })

      const playByPlayData: PlayByPlayData = {
        version: '1.0.0',
        lastUpdated: new Date().toISOString(),
        metadata: {
          totalGames: Object.keys(gamesData).length,
          seasons: seasonMetadata
        },
        games: gamesData
      }

      // Save to cache
      this.updateProgress({
        stage: 'saving',
        current: processedCount,
        total: allGames.length,
        percent: 100,
        estimatedTimeRemaining: 0,
        failedGames: failedCount,
        message: 'Saving to cache...'
      })

      const saved = PlayByPlayStorage.save(playByPlayData)

      if (!saved) {
        throw new Error('Failed to save data to localStorage')
      }

      this.updateProgress({
        stage: 'complete',
        current: processedCount,
        total: allGames.length,
        percent: 100,
        estimatedTimeRemaining: 0,
        failedGames: failedCount,
        message: `Complete! Loaded ${Object.keys(gamesData).length} games`
      })

      console.log(`✅ Successfully fetched and cached ${Object.keys(gamesData).length} games`)
      console.log(`❌ Failed to fetch ${failedCount} games`)

      return playByPlayData

    } catch (error) {
      console.error('❌ Error fetching play-by-play data:', error)

      this.updateProgress({
        stage: 'error',
        current: 0,
        total: 0,
        percent: 0,
        estimatedTimeRemaining: 0,
        failedGames: 0,
        message: error instanceof Error ? error.message : 'Unknown error occurred'
      })

      return null
    }
  }

  /**
   * Load from cache or fetch if not available
   */
  static async getOrFetch(
    onProgress?: (progress: FetchProgress) => void
  ): Promise<PlayByPlayData | null> {
    // Try to load from cache first
    const cached = PlayByPlayStorage.load()

    if (cached) {
      console.log('✅ Using cached play-by-play data')
      return cached
    }

    console.log('ℹ️ No cache found, fetching fresh data...')
    return this.fetchAndCache(onProgress)
  }

  /**
   * Abort ongoing fetch operation
   */
  static abort(): void {
    if (this.abortController) {
      this.abortController.abort()
      console.log('⚠️ Fetch operation aborted')
    }
  }

  /**
   * Update progress and call callback
   */
  private static updateProgress(progress: FetchProgress): void {
    if (this.progressCallback) {
      this.progressCallback(progress)
    }
  }
}
