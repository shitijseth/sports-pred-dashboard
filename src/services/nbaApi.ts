import axios from 'axios'
import type { Game, Team, Player, GameStats, TeamStats, LiveGame } from '../types/nba'
import { NBA_TEAMS } from '../constants/nbaTeams'
import { ESPNApiClient } from './shared/espnApi'

class NBAApiService {
  private api = axios.create({
    timeout: 30000
  })
  private espnClient = new ESPNApiClient()
  private readonly SPORT_PATH = 'basketball/nba'

  // Normalize ESPN abbreviations to match our team data
  private normalizeAbbreviation(espnAbbrev: string): string {
    const espnAbbrevMapping: { [key: string]: string } = {
      // Teams where ESPN uses different abbreviations
      'UTAH': 'UTA',
      'GS': 'GSW',
      'SA': 'SAS',
      'NO': 'NOP',
      'NY': 'NYK',
      'WSH': 'WAS',
      'PHO': 'PHX'
    }
    return espnAbbrevMapping[espnAbbrev] || espnAbbrev
  }

  async getTeams(): Promise<Team[]> {
    // Return static list of teams - reliable and fast
    return Promise.resolve(NBA_TEAMS)
  }

  async getPlayByPlay(gameId: string): Promise<any[]> {
    try {
      const response = await axios.get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`)

      if (!response.data.plays) {
        console.warn(`No play-by-play data available for game ${gameId}`)
        return []
      }

      // Process all plays and extract scoring plays
      const minuteByMinuteData: { [minute: number]: number } = {}
      let homeScore = 0
      let awayScore = 0

      response.data.plays.forEach((play: any) => {
        if (!play.scoreValue || play.scoreValue === 0) return

        // Extract period and clock
        const period = play.period?.number || 1
        const clock = play.clock?.displayValue || '12:00'

        // Parse clock (format: "MM:SS")
        const [minutes, seconds] = clock.split(':').map(Number)
        const minutesRemaining = minutes + (seconds > 0 ? 1 : 0) // Round up
        const minuteInGame = ((period - 1) * 12) + (12 - minutesRemaining) + 1

        // Initialize minute bucket if not exists
        if (!minuteByMinuteData[minuteInGame]) {
          minuteByMinuteData[minuteInGame] = 0
        }

        // Add points to this minute
        minuteByMinuteData[minuteInGame] += play.scoreValue
      })

      // Convert to array format
      const result = []
      for (let minute = 1; minute <= 48; minute++) {
        result.push({
          minute,
          points: minuteByMinuteData[minute] || 0
        })
      }

      return result
    } catch (error) {
      console.error('Error fetching play-by-play:', error)
      return []
    }
  }

  async getTodaysGames(): Promise<any[]> {
    try {
      // Try fetching from ESPN API (more reliable, no CORS issues)
      const today = new Date()
      const yesterday = new Date(today)
      yesterday.setDate(yesterday.getDate() - 1)

      // Format dates for ESPN API (YYYYMMDD)
      const formatDate = (date: Date) => {
        const year = date.getFullYear()
        const month = String(date.getMonth() + 1).padStart(2, '0')
        const day = String(date.getDate()).padStart(2, '0')
        return `${year}${month}${day}`
      }

      const todayStr = formatDate(today)
      const yesterdayStr = formatDate(yesterday)

      // Fetch games from both today and yesterday
      const [todayResponse, yesterdayResponse] = await Promise.all([
        axios.get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${todayStr}`),
        axios.get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${yesterdayStr}`)
      ])

      const processGames = (events: any[]) => {
        return events.map((event: any) => {
          const competition = event.competitions[0]
          const homeTeam = competition.competitors.find((c: any) => c.homeAway === 'home')
          const awayTeam = competition.competitors.find((c: any) => c.homeAway === 'away')

          // Map ESPN status to our status
          let statusNum = 1 // not started
          if (event.status.type.state === 'in') statusNum = 2 // in progress
          if (event.status.type.state === 'post') statusNum = 3 // final

          return {
            gameId: event.id,
            startTimeUTC: event.date,
            isGameActivated: statusNum !== 1,
            statusNum: statusNum,
            period: event.status.period || 1,
            clock: event.status.displayClock || '',
            homeTeam: {
              id: parseInt(homeTeam.id),
              triCode: this.normalizeAbbreviation(homeTeam.team.abbreviation),
              score: parseInt(homeTeam.score) || 0,
              linescore: []
            },
            visitorTeam: {
              id: parseInt(awayTeam.id),
              triCode: this.normalizeAbbreviation(awayTeam.team.abbreviation),
              score: parseInt(awayTeam.score) || 0,
              linescore: []
            }
          }
        })
      }

      const todayGames = processGames(todayResponse.data.events || [])
      const yesterdayGames = processGames(yesterdayResponse.data.events || [])

      // Filter yesterday's games to only include those still in progress
      const ongoingYesterdayGames = yesterdayGames.filter(game => game.statusNum === 2)

      // Combine today's games with ongoing games from yesterday
      const allGames = [...todayGames, ...ongoingYesterdayGames]

      return allGames
    } catch (error) {
      console.error('Error fetching today\'s games:', error)
      return []
    }
  }

  async getPlayers(page: number = 1, per_page: number = 25): Promise<{ data: Player[], meta: any }> {
    try {
      const response = await this.api.get('/commonallplayers', {
        params: {
          LeagueID: '00',
          Season: '2024-25',
          IsOnlyCurrentSeason: 1
        }
      })

      const players = response.data.resultSets[0].rowSet
      const headers = response.data.resultSets[0].headers

      return {
        data: players.slice((page - 1) * per_page, page * per_page).map((row: any) => ({
          id: row[0],
          first_name: row[2],
          last_name: row[1],
          position: '',
          team: { id: row[7] } as Team
        })),
        meta: { total: players.length }
      }
    } catch (error) {
      console.error('Error fetching players:', error)
      throw error
    }
  }

  // Cache for historical games to avoid refetching
  private gamesCache: Map<number, Game[]> = new Map()

  async getGames(season: number, page: number = 1, per_page: number = 1000): Promise<{ data: Game[], meta: any }> {
    // Cache key with version to force reload when needed (v3 = fixed abbreviation normalization)
    const cacheKey = season + 20000 // Add offset to force new cache

    // Check cache first
    if (this.gamesCache.has(cacheKey)) {
      const cachedGames = this.gamesCache.get(cacheKey)!
      return {
        data: cachedGames.slice((page - 1) * per_page, page * per_page),
        meta: { total: cachedGames.length }
      }
    }

    try {
      console.log(`Fetching real games for ${season}-${season + 1} season from ESPN API...`)
      const games: Game[] = []

      // Determine date range based on season
      // 2024-25 season: Oct 2024 - Apr 2025
      // 2025-26 season: Oct 2025 - Apr 2026
      const startYear = season
      const endYear = season + 1

      // Season typically runs from late October to mid-April
      const seasonStart = new Date(startYear, 9, 22) // Oct 22
      const seasonEnd = new Date(endYear, 3, 15) // Apr 15
      const today = new Date()

      // Don't fetch dates in the future
      const fetchEnd = today < seasonEnd ? today : seasonEnd

      console.log(`Fetching games from ${seasonStart.toISOString().split('T')[0]} to ${fetchEnd.toISOString().split('T')[0]}`)

      // Fetch games in batches (every 7 days to reduce API calls)
      const currentDate = new Date(seasonStart)
      const batchPromises: Promise<any>[] = []

      while (currentDate <= fetchEnd) {
        const dateStr = this.formatDateForESPN(currentDate)
        batchPromises.push(
          axios.get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${dateStr}`)
            .then(response => ({ date: dateStr, data: response.data }))
            .catch(err => {
              console.warn(`Failed to fetch games for ${dateStr}:`, err.message)
              return { date: dateStr, data: null }
            })
        )

        // Move to next day
        currentDate.setDate(currentDate.getDate() + 1)

        // Batch requests to avoid overwhelming the API (fetch 30 days at a time)
        if (batchPromises.length >= 30) {
          const results = await Promise.all(batchPromises)
          this.processESPNGameResults(results, games, season)
          batchPromises.length = 0 // Clear array
          // Small delay to be respectful to the API
          await new Promise(resolve => setTimeout(resolve, 500))
        }
      }

      // Process remaining batches
      if (batchPromises.length > 0) {
        const results = await Promise.all(batchPromises)
        this.processESPNGameResults(results, games, season)
      }

      console.log(`Fetched ${games.length} real games for ${season}-${season + 1} season`)

      // Cache the results
      this.gamesCache.set(cacheKey, games)

      return {
        data: games.slice((page - 1) * per_page, page * per_page),
        meta: { total: games.length }
      }
    } catch (error) {
      console.error('Error fetching historical games:', error)
      throw new Error('Failed to fetch real NBA game data. Please try again.')
    }
  }

  private formatDateForESPN(date: Date): string {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}${month}${day}`
  }

  private processESPNGameResults(results: any[], games: Game[], season: number) {
    results.forEach(result => {
      if (!result.data || !result.data.events) return

      result.data.events.forEach((event: any) => {
        const competition = event.competitions[0]
        const homeTeam = competition.competitors.find((c: any) => c.homeAway === 'home')
        const awayTeam = competition.competitors.find((c: any) => c.homeAway === 'away')

        // Only include completed games (status: post)
        if (event.status.type.state !== 'post') return

        // Map ESPN teams by abbreviation (ESPN team IDs are different from NBA official IDs)
        // Normalize abbreviations to handle ESPN variations (NY->NYK, GS->GSW, etc.)
        const homeAbbrev = this.normalizeAbbreviation(homeTeam.team.abbreviation)
        const awayAbbrev = this.normalizeAbbreviation(awayTeam.team.abbreviation)

        const homeTeamData = NBA_TEAMS.find(t => t.abbreviation === homeAbbrev)
        const awayTeamData = NBA_TEAMS.find(t => t.abbreviation === awayAbbrev)

        if (!homeTeamData || !awayTeamData) {
          console.warn(`Could not match teams: home=${homeAbbrev} (ESPN: ${homeTeam.team.abbreviation}), away=${awayAbbrev} (ESPN: ${awayTeam.team.abbreviation})`)
          return
        }

        games.push({
          id: parseInt(event.id),
          date: event.date.split('T')[0],
          home_team: homeTeamData,
          visitor_team: awayTeamData,
          home_team_score: parseInt(homeTeam.score) || 0,
          visitor_team_score: parseInt(awayTeam.score) || 0,
          season: season,
          status: 'Final'
        })
      })
    })
  }

  async getGameStats(game_id: number, page: number = 1): Promise<{ data: GameStats[], meta: any }> {
    try {
      const response = await this.api.get('/boxscoretraditionalv2', {
        params: {
          GameID: game_id
        }
      })

      const playerStats = response.data.resultSets[0].rowSet
      return {
        data: playerStats.map((row: any) => ({
          game: { id: game_id } as Game,
          player: { id: row[4] } as Player,
          team: { id: row[1] } as Team,
          min: row[8],
          pts: row[26],
          reb: row[20],
          ast: row[21],
          stl: row[22],
          blk: row[23],
          fgm: row[9],
          fga: row[10],
          fg_pct: row[11],
          fg3m: row[12],
          fg3a: row[13],
          fg3_pct: row[14],
          ftm: row[15],
          fta: row[16],
          ft_pct: row[17],
          oreb: row[18],
          dreb: row[19],
          turnover: row[24],
          pf: row[25]
        })),
        meta: { total: playerStats.length }
      }
    } catch (error) {
      console.error('Error fetching game stats:', error)
      throw error
    }
  }

  async getSeasonAverages(season: number, player_id: number): Promise<any> {
    try {
      const seasonStr = `${season}-${(season + 1).toString().slice(2)}`
      const response = await this.api.get('/playercareerstats', {
        params: {
          PlayerID: player_id,
          PerMode: 'PerGame'
        }
      })

      const seasonStats = response.data.resultSets[0].rowSet
      const seasonData = seasonStats.find((row: any) => row[1] === seasonStr)

      if (seasonData) {
        return {
          games_played: seasonData[6],
          pts: seasonData[26],
          reb: seasonData[20],
          ast: seasonData[21]
        }
      }
      return null
    } catch (error) {
      console.error('Error fetching season averages:', error)
      throw error
    }
  }

  async getTeamStats(season: number): Promise<TeamStats[]> {
    try {
      const games = await this.getGames(season, 1, 100)
      const teamStatsMap = new Map<number, any>()

      games.data.forEach(game => {
        if (!teamStatsMap.has(game.home_team.id)) {
          teamStatsMap.set(game.home_team.id, {
            team_id: game.home_team.id,
            games_played: 0,
            wins: 0,
            losses: 0,
            total_points: 0,
            total_points_allowed: 0
          })
        }

        if (!teamStatsMap.has(game.visitor_team.id)) {
          teamStatsMap.set(game.visitor_team.id, {
            team_id: game.visitor_team.id,
            games_played: 0,
            wins: 0,
            losses: 0,
            total_points: 0,
            total_points_allowed: 0
          })
        }

        const homeStats = teamStatsMap.get(game.home_team.id)
        const visitorStats = teamStatsMap.get(game.visitor_team.id)

        homeStats.games_played++
        visitorStats.games_played++

        homeStats.total_points += game.home_team_score
        homeStats.total_points_allowed += game.visitor_team_score

        visitorStats.total_points += game.visitor_team_score
        visitorStats.total_points_allowed += game.home_team_score

        if (game.home_team_score > game.visitor_team_score) {
          homeStats.wins++
          visitorStats.losses++
        } else {
          homeStats.losses++
          visitorStats.wins++
        }
      })

      return Array.from(teamStatsMap.values()).map(stats => ({
        ...stats,
        win_percentage: stats.games_played > 0 ? stats.wins / stats.games_played : 0,
        points_per_game: stats.games_played > 0 ? stats.total_points / stats.games_played : 0,
        points_allowed_per_game: stats.games_played > 0 ? stats.total_points_allowed / stats.games_played : 0,
        field_goal_percentage: 0,
        three_point_percentage: 0,
        free_throw_percentage: 0
      }))
    } catch (error) {
      console.error('Error calculating team stats:', error)
      throw error
    }
  }
}

export const nbaApi = new NBAApiService()