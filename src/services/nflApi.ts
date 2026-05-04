import axios from 'axios'
import type { Game, Team, TeamStats, LiveGame } from '../types/nfl'
import { NFL_TEAMS } from '../constants/nflTeams'
import { ESPNApiClient } from './shared/espnApi'

class NFLApiService {
  private api = axios.create({
    timeout: 30000
  })
  private espnClient = new ESPNApiClient()
  private readonly SPORT_PATH = 'football/nfl'

  // Normalize ESPN abbreviations to match our team data
  private normalizeAbbreviation(espnAbbrev: string): string {
    const espnAbbrevMapping: { [key: string]: string } = {
      'WSH': 'WSH',  // Washington
      'NE': 'NE'     // New England
    }
    return espnAbbrevMapping[espnAbbrev] || espnAbbrev
  }

  async getTeams(): Promise<Team[]> {
    return Promise.resolve(NFL_TEAMS)
  }

  async getPlayByPlay(gameId: string): Promise<any[]> {
    try {
      const response = await this.espnClient.getGameSummary(this.SPORT_PATH, gameId)

      if (!response.plays) return []

      // Process all plays and extract scoring plays
      const minuteByMinuteData: { [minute: number]: number } = {}

      response.plays.forEach((play: any) => {
        if (!play.scoreValue || play.scoreValue === 0) return

        const period = play.period?.number || 1
        const clock = play.clock?.displayValue || '15:00'

        // Parse clock (format: "MM:SS")
        const [minutes, seconds] = clock.split(':').map(Number)
        const minutesRemaining = minutes + (seconds > 0 ? 1 : 0)
        const minuteInGame = ((period - 1) * 15) + (15 - minutesRemaining) + 1

        if (!minuteByMinuteData[minuteInGame]) {
          minuteByMinuteData[minuteInGame] = 0
        }

        minuteByMinuteData[minuteInGame] += play.scoreValue
      })

      const result = []
      for (let minute = 1; minute <= 60; minute++) {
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

  async getTodaysGames(): Promise<LiveGame[]> {
    try {
      const today = new Date()
      const yesterday = new Date(today)
      yesterday.setDate(yesterday.getDate() - 1)

      const todayStr = this.espnClient.formatDate(today)
      const yesterdayStr = this.espnClient.formatDate(yesterday)

      const [todayData, yesterdayData] = await Promise.all([
        this.espnClient.getScoreboard(this.SPORT_PATH, todayStr),
        this.espnClient.getScoreboard(this.SPORT_PATH, yesterdayStr)
      ])

      const processGames = (events: any[]): LiveGame[] => {
        return events.map((event: any) => {
          const competition = event.competitions[0]
          const homeTeam = competition.competitors.find((c: any) => c.homeAway === 'home')
          const awayTeam = competition.competitors.find((c: any) => c.homeAway === 'away')

          let statusNum = 1
          if (event.status.type.state === 'in') statusNum = 2
          if (event.status.type.state === 'post') statusNum = 3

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

      const todayGames = processGames(todayData.events || [])
      const yesterdayGames = processGames(yesterdayData.events || [])
      const ongoingYesterdayGames = yesterdayGames.filter(game => game.statusNum === 2)

      return [...todayGames, ...ongoingYesterdayGames]
    } catch (error) {
      console.error('Error fetching today\'s games:', error)
      return []
    }
  }

  private gamesCache: Map<number, Game[]> = new Map()

  async getGames(season: number, page: number = 1, per_page: number = 1000): Promise<{ data: Game[], meta: any }> {
    const cacheKey = season + 20000

    if (this.gamesCache.has(cacheKey)) {
      const cachedGames = this.gamesCache.get(cacheKey)!
      return {
        data: cachedGames.slice((page - 1) * per_page, page * per_page),
        meta: { total: cachedGames.length }
      }
    }

    try {
      console.log(`Fetching real NFL games for ${season}-${season + 1} season...`)
      const games: Game[] = []

      const startYear = season
      const endYear = season + 1

      // NFL season runs from September to February
      const seasonStart = new Date(startYear, 8, 1)  // Sept 1
      const seasonEnd = new Date(endYear, 1, 15)     // Feb 15
      const today = new Date()

      const fetchEnd = today < seasonEnd ? today : seasonEnd

      console.log(`Fetching NFL games from ${seasonStart.toISOString().split('T')[0]} to ${fetchEnd.toISOString().split('T')[0]}`)

      const currentDate = new Date(seasonStart)
      const batchPromises: Promise<any>[] = []

      while (currentDate <= fetchEnd) {
        const dateStr = this.espnClient.formatDate(currentDate)
        batchPromises.push(
          this.espnClient.getScoreboard(this.SPORT_PATH, dateStr)
            .then(data => ({ date: dateStr, data: data }))
            .catch(err => {
              console.warn(`Failed to fetch games for ${dateStr}:`, err.message)
              return { date: dateStr, data: null }
            })
        )

        currentDate.setDate(currentDate.getDate() + 1)

        if (batchPromises.length >= 30) {
          const results = await Promise.all(batchPromises)
          this.processESPNGameResults(results, games, season)
          batchPromises.length = 0
          await new Promise(resolve => setTimeout(resolve, 500))
        }
      }

      if (batchPromises.length > 0) {
        const results = await Promise.all(batchPromises)
        this.processESPNGameResults(results, games, season)
      }

      console.log(`Fetched ${games.length} real NFL games for ${season}-${season + 1} season`)

      this.gamesCache.set(cacheKey, games)

      return {
        data: games.slice((page - 1) * per_page, page * per_page),
        meta: { total: games.length }
      }
    } catch (error) {
      console.error('Error fetching historical NFL games:', error)
      throw new Error('Failed to fetch real NFL game data. Please try again.')
    }
  }

  private processESPNGameResults(results: any[], games: Game[], season: number) {
    results.forEach(result => {
      if (!result.data || !result.data.events) return

      result.data.events.forEach((event: any) => {
        const competition = event.competitions[0]
        const homeTeam = competition.competitors.find((c: any) => c.homeAway === 'home')
        const awayTeam = competition.competitors.find((c: any) => c.homeAway === 'away')

        if (event.status.type.state !== 'post') return

        const homeAbbrev = this.normalizeAbbreviation(homeTeam.team.abbreviation)
        const awayAbbrev = this.normalizeAbbreviation(awayTeam.team.abbreviation)

        const homeTeamData = NFL_TEAMS.find(t => t.abbreviation === homeAbbrev)
        const awayTeamData = NFL_TEAMS.find(t => t.abbreviation === awayAbbrev)

        if (!homeTeamData || !awayTeamData) {
          console.warn(`Could not match NFL teams: home=${homeAbbrev}, away=${awayAbbrev}`)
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

  async getTeamStats(season: number): Promise<TeamStats[]> {
    try {
      const games = await this.getGames(season, 1, 1000)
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
        points_allowed_per_game: stats.games_played > 0 ? stats.total_points_allowed / stats.games_played : 0
      }))
    } catch (error) {
      console.error('Error calculating NFL team stats:', error)
      throw error
    }
  }
}

export const nflApi = new NFLApiService()
