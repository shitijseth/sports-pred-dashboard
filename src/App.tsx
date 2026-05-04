import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { nbaApi } from './services/nbaApi'
import type { Team, Game } from './types/nba'
// Play-by-play types are inferred from the hook
import { TabNavigation } from './components/layout/TabNavigation'
import { NBA_CONFIG } from './config/nbaConfig'
import { NFL_CONFIG } from './config/nflConfig'
import { NFLDashboard } from './components/nfl/NFLDashboard'
import { PlayByPlayStorage } from './services/playByPlayStorage'
import type { PlayByPlayData } from './types/playByPlay'
import { xgbPredict } from './utils/xgbInferencer'

interface GameState {
  quarter: number
  minutesInQuarter: number
  homeScore: number
  awayScore: number
  quarterScores?: number[] // Array of total points per completed quarter
  gameId?: string // Game ID for fetching play-by-play data
}

interface PredictionResult {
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

interface StatisticalData {
  mean: number
  standardDeviation: number
  oneStdRange: [number, number]
  threeStdRange: [number, number]
}

interface PredictionHistoryEntry {
  predictedTotal: number
  gameMinute: number   // 0-48 elapsed
  timestamp: number    // Date.now()
  homeScore: number
  awayScore: number
}

interface LiveGame {
  gameId: string
  startTimeUTC: string
  isGameActivated: boolean
  statusNum: number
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

function App() {
  // Tab state with localStorage persistence
  const [activeTab, setActiveTab] = useState<string>(() => {
    return localStorage.getItem('activeTab') || 'nba'
  })

  // Persist tab selection
  useEffect(() => {
    localStorage.setItem('activeTab', activeTab)
  }, [activeTab])

  const [teams, setTeams] = useState<Team[]>([])
  const [games, setGames] = useState<Game[]>([])
  const [liveGames, setLiveGames] = useState<LiveGame[]>([])
  const [homeTeam, setHomeTeam] = useState<number | null>(null)
  const [visitorTeam, setVisitorTeam] = useState<number | null>(null)
  const [gameState, setGameState] = useState<GameState>({
    quarter: 1,
    minutesInQuarter: 0,
    homeScore: 0,
    awayScore: 0
  })
  const [prediction, setPrediction] = useState<PredictionResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [dataLoading, setDataLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [hoveredPoint, setHoveredPoint] = useState<{x: number, y: number, value: number} | null>(null)
  const [liveGameMinuteData, setLiveGameMinuteData] = useState<{minute: number, points: number}[]>([])
  const [isFollowingLiveGame, setIsFollowingLiveGame] = useState(false) // Track if we're following a live game
  const [predictionHistory, setPredictionHistory] = useState<PredictionHistoryEntry[]>([])

  // Refs to avoid stale closures in intervals
  const gameIdRef = useRef<string | undefined>(undefined)
  const isFollowingRef = useRef(false)
  const predictionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Zoom and pan state for trajectory chart
  const [zoomLevel, setZoomLevel] = useState(1)
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 })
  const [isBoxSelecting, setIsBoxSelecting] = useState(false)
  const [boxStart, setBoxStart] = useState({ x: 0, y: 0 })
  const [boxEnd, setBoxEnd] = useState({ x: 0, y: 0 })

  // Load historical play-by-play data from localStorage cache (read-only)
  // To update data, use test-playbyplay.html page
  const [playByPlayData, setPlayByPlayData] = useState<PlayByPlayData | null>(null)

  useEffect(() => {
    const cached = PlayByPlayStorage.load()
    if (cached) {
      console.log(`📊 Loaded ${Object.keys(cached.games).length} games from localStorage cache`)
      setPlayByPlayData(cached)
    } else {
      console.log('ℹ️ No play-by-play cache found. Use test-playbyplay.html to fetch data.')
    }
  }, [])

  // Fetch teams and games on mount
  useEffect(() => {
    const fetchData = async () => {
      try {
        setDataLoading(true)
        setError(null)

        console.log('Fetching teams...')
        // Fetch teams
        const teamsData = await nbaApi.getTeams()
        console.log('Teams fetched:', teamsData.length)
        setTeams(teamsData)

        console.log('Fetching games...')
        // Fetch games for both 2024-25 and 2025-26 seasons
        const [games2024, games2025] = await Promise.all([
          nbaApi.getGames(2024, 1, 1000), // 2024-25 season (completed)
          nbaApi.getGames(2025, 1, 1000)  // 2025-26 season (ongoing)
        ])

        console.log('2024-25 season games:', games2024.data.length)
        console.log('2025-26 season games:', games2025.data.length)

        // Combine both seasons
        const allGames = [...games2024.data, ...games2025.data]
        const filteredGames = allGames.filter(g => g.home_team_score > 0 && g.visitor_team_score > 0)
        console.log('Total games from both seasons:', filteredGames.length)
        setGames(filteredGames)

      } catch (err: any) {
        console.error('Error fetching NBA data:', err)
        if (err.response?.status === 429) {
          setError('Too many requests. Please wait a moment and try again.')
        } else if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
          setError('Request timed out. The NBA API is slow to respond. Please try again.')
        } else {
          setError('Failed to load NBA data from NBA.com. Please check your internet connection and try again.')
        }
      } finally {
        setDataLoading(false)
      }
    }

    fetchData()
  }, [])

  // Fetch today's live games - uses refs to avoid stale closure issues
  const fetchLiveGames = useCallback(async () => {
    try {
      const todaysGames = await nbaApi.getTodaysGames()
      console.log('Fetched live games:', todaysGames.length, 'games, following:', gameIdRef.current)
      setLiveGames(todaysGames || [])

      // If we have a game loaded, update its current state from the refresh
      const currentGameId = gameIdRef.current
      if (currentGameId) {
        const updatedGame = todaysGames.find(g => g.gameId === currentGameId)
        if (updatedGame) {
          console.log(`🔄 Auto-updating game ${currentGameId}: Q${updatedGame.period} ${updatedGame.clock} - ${updatedGame.homeTeam.score}-${updatedGame.visitorTeam.score}`)

          // Update live status (game might have ended)
          const isStillLive = updatedGame.statusNum === 2
          setIsFollowingLiveGame(isStillLive)
          isFollowingRef.current = isStillLive

          if (!isStillLive && updatedGame.statusNum === 3) {
            console.log('🏁 Game has ended! Final score update.')
          }

          // Calculate minutes from clock
          let minutesElapsed = 0
          if (updatedGame.clock && updatedGame.clock.includes(':')) {
            const clockParts = updatedGame.clock.split(':')
            const minutesRemaining = parseInt(clockParts[0]) || 0
            minutesElapsed = Math.max(0, 12 - minutesRemaining)
          } else if (updatedGame.period > 0) {
            minutesElapsed = 12
          }

          // For completed games, set to full game (Q4, 12 minutes)
          if (updatedGame.statusNum === 3) {
            setGameState(prev => ({
              ...prev,
              quarter: 4,
              minutesInQuarter: 12,
              homeScore: updatedGame.homeTeam.score,
              awayScore: updatedGame.visitorTeam.score
            }))
          } else {
            setGameState(prev => ({
              ...prev,
              quarter: updatedGame.period > 0 ? updatedGame.period : 1,
              minutesInQuarter: minutesElapsed,
              homeScore: updatedGame.homeTeam.score,
              awayScore: updatedGame.visitorTeam.score
            }))
          }
        }
      }
    } catch (err) {
      console.error('Error fetching live games:', err)
      setLiveGames([])
    }
  }, [])

  // Fetch live games on mount and refresh every 5 seconds
  useEffect(() => {
    // Only fetch live games after main data is loaded
    if (!dataLoading) {
      fetchLiveGames()
      const interval = setInterval(fetchLiveGames, 5000) // Refresh every 5 seconds
      return () => clearInterval(interval)
    }
  }, [dataLoading, fetchLiveGames])

  // Auto-refresh play-by-play data every 5 seconds ONLY for live games
  useEffect(() => {
    // Use refs to check if we should refresh (avoids stale closure)
    const refreshPlayByPlay = async () => {
      const currentGameId = gameIdRef.current
      const isLive = isFollowingRef.current

      if (!currentGameId || !isLive) return

      try {
        console.log('🔄 Auto-refreshing play-by-play data for live game...')
        const minuteData = await nbaApi.getPlayByPlay(currentGameId)
        setLiveGameMinuteData(minuteData)
      } catch (err) {
        console.error('Error refreshing play-by-play:', err)
      }
    }

    // Initial fetch if we're following a live game
    if (gameState.gameId && isFollowingLiveGame) {
      refreshPlayByPlay()
    }

    const interval = setInterval(refreshPlayByPlay, 5000) // Refresh every 5 seconds
    return () => clearInterval(interval)
  }, [gameState.gameId, isFollowingLiveGame])

  // Auto-update prediction when game state changes
  useEffect(() => {
    if (!homeTeam || !visitorTeam) return

    // Only auto-update if the game has started (scores > 0)
    const currentTotal = gameState.homeScore + gameState.awayScore
    if (currentTotal === 0) return

    // Automatically update prediction when scores change
    makePrediction()
  }, [gameState.homeScore, gameState.awayScore, gameState.quarter, gameState.minutesInQuarter])

  // Clear prediction history when teams change
  useEffect(() => {
    setPredictionHistory([])
  }, [homeTeam, visitorTeam])

  // Load live game data into predictor
  const loadLiveGame = (game: LiveGame) => {
    console.log('Loading live game:', game)

    // Find matching teams by abbreviation (abbreviations are already normalized by the API)
    const homeTeamMatch = teams.find(t => t.abbreviation === game.homeTeam.triCode)
    const visitorTeamMatch = teams.find(t => t.abbreviation === game.visitorTeam.triCode)

    console.log('Matched teams:', {
      abbreviations: { home: game.homeTeam.triCode, visitor: game.visitorTeam.triCode },
      homeTeamMatch,
      visitorTeamMatch
    })

    if (homeTeamMatch && visitorTeamMatch) {
      setHomeTeam(homeTeamMatch.id)
      setVisitorTeam(visitorTeamMatch.id)

      // Track if this is a live game for auto-refresh (set both state and ref)
      const isLive = game.statusNum === 2
      setIsFollowingLiveGame(isLive)
      isFollowingRef.current = isLive
      gameIdRef.current = game.gameId
      console.log(`🎯 Following game ${game.gameId}: ${isLive ? 'LIVE - will auto-update' : 'COMPLETED'} (statusNum: ${game.statusNum})`)

      // Calculate minutes from clock (e.g., "10:23" -> 10, or "" for not started)
      let minutesElapsed = 0
      if (game.clock && game.clock.includes(':')) {
        const clockParts = game.clock.split(':')
        const minutesRemaining = parseInt(clockParts[0]) || 0
        minutesElapsed = Math.max(0, 12 - minutesRemaining)
      } else if (game.period > 0) {
        // If no clock but game has started, assume end of period
        minutesElapsed = 12
      }

      // Extract quarter-by-quarter scores from linescore
      const quarterScores: number[] = []
      if (game.homeTeam.linescore && game.visitorTeam.linescore) {
        const numCompletedQuarters = Math.min(game.homeTeam.linescore.length, game.visitorTeam.linescore.length)
        for (let i = 0; i < numCompletedQuarters; i++) {
          const homeQ = game.homeTeam.linescore[i]?.score || 0
          const awayQ = game.visitorTeam.linescore[i]?.score || 0
          quarterScores.push(homeQ + awayQ)
        }
      }

      setGameState({
        quarter: game.period > 0 ? game.period : 1,
        minutesInQuarter: minutesElapsed,
        homeScore: game.homeTeam.score,
        awayScore: game.visitorTeam.score,
        quarterScores: quarterScores.length > 0 ? quarterScores : undefined,
        gameId: game.gameId
      })
      setPredictionHistory([])

      // For LIVE games (statusNum === 2), always fetch fresh data from API
      // For COMPLETED games (statusNum === 3), use cached data if available
      const isLiveGame = game.statusNum === 2
      const cachedGameData = playByPlayData?.games[game.gameId]

      if (!isLiveGame && cachedGameData && cachedGameData.m && cachedGameData.m.length > 0) {
        // Use cached historical data for completed games
        console.log(`📊 Using CACHED play-by-play data for completed game ${game.gameId}`)
        const minuteData = cachedGameData.m.map((points, index) => ({
          minute: index + 1,
          points: points
        }))
        setLiveGameMinuteData(minuteData)
      } else {
        // Fetch from API for live games or if no cache exists
        console.log(`🔴 Fetching LIVE play-by-play data for game ${game.gameId}`)
        nbaApi.getPlayByPlay(game.gameId).then(minuteData => {
          console.log('Fetched play-by-play data from API:', minuteData)
          setLiveGameMinuteData(minuteData)
        }).catch(err => {
          console.error('Error fetching play-by-play:', err)
          setLiveGameMinuteData([])
        })
      }
    } else {
      console.error('Could not match teams:', game.homeTeam.triCode, game.visitorTeam.triCode)
    }
  }

  const seasonStats = useMemo(() => {
    return games.map(game => ({
      quarter: 4,
      timeInQuarter: 12,
      totalPoints: game.home_team_score + game.visitor_team_score,
      homeScore: game.home_team_score,
      awayScore: game.visitor_team_score
    }))
  }, [games])

  // Calculate points per minute statistics from REAL historical play-by-play data
  // Uses actual minute-by-minute scoring from past games when available
  const pointsPerMinuteStats = useMemo(() => {
    // Use real play-by-play data if available
    if (playByPlayData && Object.keys(playByPlayData.games).length > 0) {
      console.log(`📊 Using REAL play-by-play data from ${Object.keys(playByPlayData.games).length} games`)

      const minuteStats = []
      const gamesArray = Object.values(playByPlayData.games)

      // For each minute 1-48, calculate stats from real data
      for (let minute = 1; minute <= 48; minute++) {
        const pointsInThisMinute: number[] = []

        // Get actual points scored in this minute from all games
        gamesArray.forEach(game => {
          if (game.m && game.m.length >= minute) {
            // game.m is 0-indexed, minute is 1-indexed
            const points = game.m[minute - 1]
            if (typeof points === 'number' && points >= 0) {
              pointsInThisMinute.push(points)
            }
          }
        })

        if (pointsInThisMinute.length > 0) {
          // Calculate mean and standard deviation from real data
          const mean = pointsInThisMinute.reduce((a, b) => a + b, 0) / pointsInThisMinute.length
          const variance = pointsInThisMinute.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / pointsInThisMinute.length
          const stdDev = Math.sqrt(variance)

          minuteStats.push({
            minute,
            avgPoints: mean,
            stdDev,
            upperBound: mean + stdDev,
            lowerBound: Math.max(0, mean - stdDev),
            threeStdUpperBound: mean + 3 * stdDev,
            threeStdLowerBound: Math.max(0, mean - 3 * stdDev)
          })
        } else {
          // Fallback for missing data
          minuteStats.push({
            minute,
            avgPoints: 4.5,
            stdDev: 1.5,
            upperBound: 6,
            lowerBound: 3,
            threeStdUpperBound: 9,
            threeStdLowerBound: 0
          })
        }
      }

      return minuteStats
    }

    // Fallback: Use simulated baseline if no play-by-play data loaded yet
    if (games.length === 0) return []

    console.log(`⚠️ Using SIMULATED baseline - play-by-play data not yet loaded`)
    const minuteStats = []

    for (let minute = 1; minute <= 48; minute++) {
      const pointsInThisMinute: number[] = []

      games.forEach(game => {
        const totalPoints = game.home_team_score + game.visitor_team_score
        const minuteFactor = 1 + 0.3 * Math.sin((minute - 1) * Math.PI / 48)
        const avgPointsPerMinute = totalPoints / 48
        const pointsThisMinute = avgPointsPerMinute * minuteFactor + (Math.random() - 0.5) * 1.5
        pointsInThisMinute.push(Math.max(0, pointsThisMinute))
      })

      const mean = pointsInThisMinute.reduce((a, b) => a + b, 0) / pointsInThisMinute.length
      const variance = pointsInThisMinute.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / pointsInThisMinute.length
      const stdDev = Math.sqrt(variance)

      minuteStats.push({
        minute,
        avgPoints: mean,
        stdDev,
        upperBound: mean + stdDev,
        lowerBound: Math.max(0, mean - stdDev),
        threeStdUpperBound: mean + 3 * stdDev,
        threeStdLowerBound: Math.max(0, mean - 3 * stdDev)
      })
    }

    return minuteStats
  }, [games, playByPlayData])

  // Calculate current game's minute-by-minute trajectory
  const currentGameTrajectory = useMemo(() => {
    const currentTotal = gameState.homeScore + gameState.awayScore
    const currentMinute = (gameState.quarter - 1) * 12 + gameState.minutesInQuarter

    if (currentTotal === 0 || currentMinute === 0) return []

    // Use real play-by-play data to create cumulative trajectory
    if (liveGameMinuteData.length > 0) {
      console.log(`✅ Using REAL play-by-play data: ${liveGameMinuteData.length} minutes, current game minute: ${currentMinute}`)
      const trajectory = []
      let cumulativePoints = 0

      // Add starting point
      trajectory.push({
        minute: 0,
        cumulativePoints: 0
      })

      // Build cumulative points from minute-by-minute data
      for (let i = 0; i < liveGameMinuteData.length && liveGameMinuteData[i].minute <= currentMinute; i++) {
        cumulativePoints += liveGameMinuteData[i].points
        trajectory.push({
          minute: liveGameMinuteData[i].minute,
          cumulativePoints: cumulativePoints
        })
      }

      console.log(`Built trajectory with ${trajectory.length} points, cumulative total: ${cumulativePoints}, actual score: ${currentTotal}`)

      // Ensure the final point matches the actual current score
      // This corrects for any discrepancies in play-by-play data
      if (trajectory.length > 0 && Math.abs(cumulativePoints - currentTotal) > 0.1) {
        console.log(`⚠️ Adjusting trajectory: play-by-play total=${cumulativePoints}, actual score=${currentTotal}`)

        // Replace the last point with the actual score
        trajectory[trajectory.length - 1] = {
          minute: currentMinute,
          cumulativePoints: currentTotal
        }
      }

      return trajectory
    }

    // Fallback: straight line if no play-by-play data
    console.warn(`⚠️ FALLBACK: Using straight line - no play-by-play data available (liveGameMinuteData length: ${liveGameMinuteData.length})`)
    return [
      { minute: 0, cumulativePoints: 0 },
      { minute: currentMinute, cumulativePoints: currentTotal }
    ]
  }, [gameState, liveGameMinuteData])

  // Calculate current game's minute-by-minute points using real play-by-play data
  const currentGameMinuteByMinute = useMemo(() => {
    // Use the fetched play-by-play data if available
    if (liveGameMinuteData.length > 0) {
      const currentMinute = (gameState.quarter - 1) * 12 + gameState.minutesInQuarter
      // Only return data up to the current minute
      return liveGameMinuteData.filter(d => d.minute <= currentMinute && d.points > 0)
    }

    return []
  }, [liveGameMinuteData, gameState])

  // Calculate team-specific statistics
  const teamStats = useMemo(() => {
    if (games.length === 0) return new Map()

    const statsMap = new Map<number, {
      teamId: number
      gamesPlayed: number
      avgPointsScored: number
      avgPointsAllowed: number
      wins: number
      losses: number
      highScore: number
      lowScore: number
      recentForm: string[]
    }>()

    // Initialize stats for all teams
    teams.forEach(team => {
      statsMap.set(team.id, {
        teamId: team.id,
        gamesPlayed: 0,
        avgPointsScored: 0,
        avgPointsAllowed: 0,
        wins: 0,
        losses: 0,
        highScore: 0,
        lowScore: 999,
        recentForm: []
      })
    })

    // Calculate stats from games
    games.forEach(game => {
      const homeStats = statsMap.get(game.home_team.id)
      const awayStats = statsMap.get(game.visitor_team.id)

      if (homeStats && awayStats) {
        // Update games played
        homeStats.gamesPlayed++
        awayStats.gamesPlayed++

        // Update scores
        homeStats.avgPointsScored = ((homeStats.avgPointsScored * (homeStats.gamesPlayed - 1)) + game.home_team_score) / homeStats.gamesPlayed
        homeStats.avgPointsAllowed = ((homeStats.avgPointsAllowed * (homeStats.gamesPlayed - 1)) + game.visitor_team_score) / homeStats.gamesPlayed
        awayStats.avgPointsScored = ((awayStats.avgPointsScored * (awayStats.gamesPlayed - 1)) + game.visitor_team_score) / awayStats.gamesPlayed
        awayStats.avgPointsAllowed = ((awayStats.avgPointsAllowed * (awayStats.gamesPlayed - 1)) + game.home_team_score) / awayStats.gamesPlayed

        // Update high/low scores
        homeStats.highScore = Math.max(homeStats.highScore, game.home_team_score)
        homeStats.lowScore = Math.min(homeStats.lowScore, game.home_team_score)
        awayStats.highScore = Math.max(awayStats.highScore, game.visitor_team_score)
        awayStats.lowScore = Math.min(awayStats.lowScore, game.visitor_team_score)

        // Update wins/losses
        if (game.home_team_score > game.visitor_team_score) {
          homeStats.wins++
          awayStats.losses++
          if (homeStats.recentForm.length < 5) homeStats.recentForm.push('W')
          if (awayStats.recentForm.length < 5) awayStats.recentForm.push('L')
        } else {
          homeStats.losses++
          awayStats.wins++
          if (homeStats.recentForm.length < 5) homeStats.recentForm.push('L')
          if (awayStats.recentForm.length < 5) awayStats.recentForm.push('W')
        }
      }
    })

    return statsMap
  }, [games, teams])

  // Calculate matchup history
  const matchupHistory = useMemo(() => {
    if (!homeTeam || !visitorTeam || games.length === 0) return null

    const matchups = games.filter(game =>
      (game.home_team.id === homeTeam && game.visitor_team.id === visitorTeam) ||
      (game.home_team.id === visitorTeam && game.visitor_team.id === homeTeam)
    )

    if (matchups.length === 0) return null

    let homeWins = 0
    let visitorWins = 0
    let totalPointsHome = 0
    let totalPointsVisitor = 0

    matchups.forEach(game => {
      if (game.home_team.id === homeTeam) {
        totalPointsHome += game.home_team_score
        totalPointsVisitor += game.visitor_team_score
        if (game.home_team_score > game.visitor_team_score) homeWins++
        else visitorWins++
      } else {
        totalPointsHome += game.visitor_team_score
        totalPointsVisitor += game.home_team_score
        if (game.visitor_team_score > game.home_team_score) homeWins++
        else visitorWins++
      }
    })

    return {
      gamesPlayed: matchups.length,
      homeWins,
      visitorWins,
      avgPointsHome: totalPointsHome / matchups.length,
      avgPointsVisitor: totalPointsVisitor / matchups.length,
      recentGames: matchups.slice(-5).map(game => ({
        homeScore: game.home_team.id === homeTeam ? game.home_team_score : game.visitor_team_score,
        visitorScore: game.home_team.id === homeTeam ? game.visitor_team_score : game.home_team_score,
        winner: (game.home_team.id === homeTeam && game.home_team_score > game.visitor_team_score) ||
                (game.visitor_team.id === homeTeam && game.visitor_team_score > game.home_team_score) ? 'home' : 'visitor'
      }))
    }
  }, [homeTeam, visitorTeam, games])

  // Calculate statistical analysis from REAL historical play-by-play data
  // This is used for the trajectory chart's expected line and confidence bands
  const statisticalAnalysis = useMemo((): StatisticalData => {
    // Use real play-by-play data if available (from localStorage cache)
    if (playByPlayData && Object.keys(playByPlayData.games).length > 0) {
      const gamesArray = Object.values(playByPlayData.games)
      const totalPoints = gamesArray.map(game => game.hs + game.as) // home score + away score

      console.log(`📊 Statistical analysis using ${totalPoints.length} games from localStorage cache`)

      const mean = totalPoints.reduce((a, b) => a + b, 0) / totalPoints.length
      const variance = totalPoints.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / totalPoints.length
      const stdDev = Math.sqrt(variance)

      return {
        mean,
        standardDeviation: stdDev,
        oneStdRange: [mean - stdDev, mean + stdDev],
        threeStdRange: [mean - 3 * stdDev, mean + 3 * stdDev]
      }
    }

    // Fallback to API data if no localStorage cache
    if (seasonStats.length > 0) {
      console.log(`⚠️ Statistical analysis using ${seasonStats.length} games from API (no localStorage cache)`)
      const totalPoints = seasonStats.map(game => game.totalPoints)
      const mean = totalPoints.reduce((a, b) => a + b, 0) / totalPoints.length
      const variance = totalPoints.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / totalPoints.length
      const stdDev = Math.sqrt(variance)

      return {
        mean,
        standardDeviation: stdDev,
        oneStdRange: [mean - stdDev, mean + stdDev],
        threeStdRange: [mean - 3 * stdDev, mean + 3 * stdDev]
      }
    }

    // Default fallback
    return {
      mean: 220,
      standardDeviation: 15,
      oneStdRange: [205, 235],
      threeStdRange: [175, 265]
    }
  }, [playByPlayData, seasonStats])

  const makePrediction = async () => {
    if (!homeTeam || !visitorTeam) return
    setLoading(true)

    // Cancel any pending prediction to debounce rapid state changes
    if (predictionTimeoutRef.current) {
      clearTimeout(predictionTimeoutRef.current)
    }

    // Use a shorter timeout and add error handling
    predictionTimeoutRef.current = setTimeout(async () => {
      try {
        const homeTeamData = teams.find(t => t.id === homeTeam)
        const visitorTeamData = teams.find(t => t.id === visitorTeam)

        if (!homeTeamData || !visitorTeamData) {
          console.error('Teams not found:', homeTeam, visitorTeam)
          setLoading(false)
          return
        }

        const currentTotal = gameState.homeScore + gameState.awayScore
        const quarterProgress = (gameState.quarter - 1) + (gameState.minutesInQuarter / 12)
        const gameProgress = quarterProgress / 4
        const currentPace = gameProgress > 0 ? currentTotal / gameProgress : 0
        const historicalAverage = statisticalAnalysis.mean
        const quarterFactors = [1.0, 0.95, 1.05, 1.1]

        // Build team stats map keyed by abbreviation for XGBoost inferencer
        const teamStatsByAbb = new Map<string, { avgScored: number; avgAllowed: number }>()
        for (const team of teams) {
          const stats = teamStats.get(team.id)
          if (stats) {
            teamStatsByAbb.set(team.abbreviation, {
              avgScored: stats.avgPointsScored,
              avgAllowed: stats.avgPointsAllowed,
            })
          }
        }

        // Try XGBoost prediction first; fall back to pace-blend on any error
        let xgbResult: { predictedFinalHomeScore: number; predictedFinalAwayScore: number; confidence: number } | null = null
        try {
          xgbResult = await xgbPredict(
            gameState,
            homeTeamData.abbreviation,
            visitorTeamData.abbreviation,
            teamStatsByAbb,
            2  // 2024-25 is the latest trained season index
          )
        } catch {
          // model files absent or traversal error — fall through to pace-blend
        }

        let predictedFinalHomeScore: number
        let predictedFinalAwayScore: number
        let confidence: number
        let modelSource: 'xgboost' | 'pace-blend'

        if (xgbResult) {
          predictedFinalHomeScore = xgbResult.predictedFinalHomeScore
          predictedFinalAwayScore = xgbResult.predictedFinalAwayScore
          confidence = xgbResult.confidence
          modelSource = 'xgboost'
        } else {
          // Pace-blend fallback (original logic)
          let predictedRemaining = 0
          if (gameProgress < 1.0) {
            const remainingProgress = 1.0 - gameProgress
            const adjustedPace = (currentPace * 0.7) + (historicalAverage * 0.3)
            predictedRemaining = adjustedPace * remainingProgress
          }
          const predictedTotal = currentTotal + predictedRemaining
          const currentHomePct = currentTotal > 0 ? gameState.homeScore / currentTotal : 0.52
          const homeAdvantage = 0.02
          const finalHomePct = Math.max(0.4, Math.min(0.6, currentHomePct + homeAdvantage))
          predictedFinalHomeScore = Math.round(predictedTotal * finalHomePct)
          predictedFinalAwayScore = Math.round(predictedTotal * (1 - finalHomePct))
          confidence = Math.min(0.95, 0.6 + (gameProgress * 0.3))
          modelSource = 'pace-blend'
        }

        const predictedTotal = predictedFinalHomeScore + predictedFinalAwayScore

        setPrediction({
          homeTeam: `${homeTeamData.city} ${homeTeamData.name}`,
          visitorTeam: `${visitorTeamData.city} ${visitorTeamData.name}`,
          predictedFinalHomeScore,
          predictedFinalAwayScore,
          predictedTotal,
          confidence,
          modelSource,
          rationale: {
            currentPace: Math.round(currentPace),
            historicalAverage: Math.round(historicalAverage),
            quarterFactors: `Q${gameState.quarter} typically ${(quarterFactors[gameState.quarter - 1] * 100 - 100).toFixed(0)}% vs average`,
            timeFactors: `${(gameProgress * 100).toFixed(1)}% complete, ${((1 - gameProgress) * 48).toFixed(1)} mins remaining`,
            scoreFactors: `Current total: ${currentTotal}, Home ${gameState.homeScore}-${gameState.awayScore} Away`
          }
        })

        // Append to prediction history
        const gameMinute = (gameState.quarter - 1) * 12 + gameState.minutesInQuarter
        setPredictionHistory(prev => [...prev, {
          predictedTotal,
          gameMinute,
          timestamp: Date.now(),
          homeScore: gameState.homeScore,
          awayScore: gameState.awayScore
        }])

        setLoading(false)
      } catch (err) {
        console.error('Error making prediction:', err)
        setLoading(false)
      }
    }, 500)
  }

  const generateScoreChart = () => {
    const chartData = []
    const currentGame = gameState.homeScore + gameState.awayScore
    const currentTime = (gameState.quarter - 1) * 12 + gameState.minutesInQuarter

    for (let minute = 0; minute <= 48; minute += 2) {
      const gameProgress = minute / 48
      const expectedScore = statisticalAnalysis.mean * gameProgress
      const oneStdUpper = (statisticalAnalysis.mean + statisticalAnalysis.standardDeviation) * gameProgress
      const oneStdLower = Math.max(0, (statisticalAnalysis.mean - statisticalAnalysis.standardDeviation) * gameProgress)
      const threeStdUpper = (statisticalAnalysis.mean + 3 * statisticalAnalysis.standardDeviation) * gameProgress
      const threeStdLower = Math.max(0, (statisticalAnalysis.mean - 3 * statisticalAnalysis.standardDeviation) * gameProgress)

      chartData.push({
        minute,
        expected: Math.round(expectedScore),
        oneStdUpper: Math.round(oneStdUpper),
        oneStdLower: Math.round(oneStdLower),
        threeStdUpper: Math.round(threeStdUpper),
        threeStdLower: Math.round(threeStdLower),
        isCurrentGame: Math.abs(minute - currentTime) < 2,
        currentScore: Math.abs(minute - currentTime) < 2 ? currentGame : null
      })
    }
    return chartData
  }

  const chartData = generateScoreChart()

  const predictionDeltas = useMemo(() => {
    const len = predictionHistory.length
    if (len === 0) return null

    const current = predictionHistory[len - 1]
    const currentMinute = current.gameMinute

    // Last 1 prediction delta
    const last1Pred = len >= 2 ? current.predictedTotal - predictionHistory[len - 2].predictedTotal : null

    // Last 3 predictions delta
    const last3Preds = len >= 4 ? current.predictedTotal - predictionHistory[len - 4].predictedTotal : null

    // Time-based deltas: find most recent entry with gameMinute <= currentMinute - N
    const findTimeDelta = (minutes: number): number | null => {
      const targetMinute = currentMinute - minutes
      if (targetMinute < 0) return null
      for (let i = len - 2; i >= 0; i--) {
        if (predictionHistory[i].gameMinute <= targetMinute) {
          return current.predictedTotal - predictionHistory[i].predictedTotal
        }
      }
      return null
    }

    const last1Min = findTimeDelta(1)
    const last3Min = findTimeDelta(3)
    const last5Min = findTimeDelta(5)

    return { last1Pred, last3Preds, last1Min, last3Min, last5Min }
  }, [predictionHistory])

  const handleChartMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isDragging && e.ctrlKey) {
      // Pan mode (Ctrl+Drag)
      const deltaX = e.clientX - dragStart.x
      const deltaY = e.clientY - dragStart.y
      setPanOffset({
        x: panOffset.x + deltaX,
        y: panOffset.y + deltaY
      })
      setDragStart({ x: e.clientX, y: e.clientY })
      setHoveredPoint(null)
    } else if (isBoxSelecting) {
      // Box selection mode
      const rect = e.currentTarget.getBoundingClientRect()
      setBoxEnd({ x: e.clientX - rect.left, y: e.clientY - rect.top })
    }
  }

  const handleChartMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top

    if (e.ctrlKey) {
      // Pan mode
      setIsDragging(true)
      setDragStart({ x: e.clientX, y: e.clientY })
    } else {
      // Box selection mode
      setIsBoxSelecting(true)
      setBoxStart({ x, y })
      setBoxEnd({ x, y })
    }
    e.preventDefault()
  }

  const handleChartMouseUp = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isBoxSelecting) {
      // Calculate zoom from box selection
      const width = Math.abs(boxEnd.x - boxStart.x)
      const height = Math.abs(boxEnd.y - boxStart.y)

      // Only zoom if the box is significant (> 20px)
      if (width > 20 && height > 20) {
        const rect = e.currentTarget.getBoundingClientRect()
        const svgWidth = rect.width
        const svgHeight = rect.height

        // Calculate new zoom level
        const zoomX = svgWidth / width
        const zoomY = svgHeight / height
        const newZoom = Math.min(zoomX, zoomY, 5) // Cap at 5x

        // Calculate new pan offset to center the selected area
        const centerX = (boxStart.x + boxEnd.x) / 2
        const centerY = (boxStart.y + boxEnd.y) / 2
        const offsetX = (centerX - svgWidth / 2) * newZoom
        const offsetY = (centerY - svgHeight / 2) * newZoom

        setZoomLevel(newZoom)
        setPanOffset({ x: offsetX, y: offsetY })
      }

      setIsBoxSelecting(false)
    }
    setIsDragging(false)
  }

  const zoomIn = () => {
    setZoomLevel(Math.min(zoomLevel * 1.5, 5))
  }

  const zoomOut = () => {
    setZoomLevel(Math.max(zoomLevel / 1.5, 0.5))
  }

  const resetZoom = () => {
    setZoomLevel(1)
    setPanOffset({ x: 0, y: 0 })
  }

  const colors = {
    bg: '#0a0e1a',
    cardBg: '#0f1419',
    border: '#1f2937',
    text: '#f3f4f6',
    textMuted: '#9ca3af',
    primary: '#5b8def',
    accent: '#8b5cf6',
    success: '#10b981',
    danger: '#ef4444',
  }

  const styles = {
    container: {
      minHeight: '100vh',
      backgroundColor: colors.bg,
      color: colors.text,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      padding: '2rem'
    },
    grid: {
      display: 'grid',
      gridTemplateColumns: '400px 1fr',
      gap: '2rem',
      maxWidth: '1600px',
      margin: '0 auto'
    } as React.CSSProperties,
    leftPanel: {
      backgroundColor: colors.cardBg,
      borderRadius: '1.5rem',
      padding: '2rem',
      height: 'fit-content',
      maxHeight: 'calc(100vh - 4rem)',
      overflowY: 'auto' as const,
      border: `1px solid ${colors.border}`
    },
    header: {
      fontSize: '1.5rem',
      fontWeight: '700',
      marginBottom: '2rem',
      display: 'flex',
      alignItems: 'center',
      gap: '0.75rem'
    },
    label: {
      fontSize: '0.75rem',
      fontWeight: '700',
      textTransform: 'uppercase' as const,
      letterSpacing: '1px',
      marginBottom: '0.75rem',
      color: colors.text
    },
    select: {
      width: '100%',
      padding: '1rem',
      backgroundColor: '#1a1f2e',
      border: `1px solid ${colors.border}`,
      borderRadius: '0.75rem',
      color: colors.text,
      fontSize: '0.95rem',
      marginBottom: '1.5rem',
      cursor: 'pointer',
      outline: 'none'
    },
    input: {
      width: '100%',
      padding: '1rem',
      backgroundColor: '#1a1f2e',
      border: `1px solid ${colors.border}`,
      borderRadius: '0.75rem',
      color: colors.text,
      fontSize: '0.95rem',
      outline: 'none'
    },
    inputGrid: {
      display: 'grid',
      gridTemplateColumns: '1fr 1fr',
      gap: '1rem',
      marginBottom: '1.5rem'
    },
    button: {
      width: '100%',
      padding: '1.25rem',
      background: 'linear-gradient(135deg, #5b8def 0%, #8b5cf6 100%)',
      border: 'none',
      borderRadius: '0.75rem',
      color: 'white',
      fontSize: '1rem',
      fontWeight: '700',
      cursor: 'pointer',
      marginTop: '1rem',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '0.5rem',
      transition: 'transform 0.2s, box-shadow 0.2s',
      boxShadow: '0 4px 20px rgba(91, 141, 239, 0.3)'
    },
    rightPanel: {
      display: 'flex',
      flexDirection: 'column' as const,
      gap: '2rem'
    },
    chartCard: {
      backgroundColor: colors.cardBg,
      borderRadius: '1.5rem',
      padding: '2rem',
      border: `1px solid ${colors.border}`
    },
    chartHeader: {
      fontSize: '1.25rem',
      fontWeight: '700',
      marginBottom: '2rem',
      display: 'flex',
      alignItems: 'center',
      gap: '0.75rem'
    },
    statsGrid: {
      display: 'grid',
      gridTemplateColumns: 'repeat(4, 1fr)',
      gap: '1.5rem',
      marginBottom: '2rem'
    },
    statCard: {
      backgroundColor: colors.cardBg,
      borderRadius: '1rem',
      padding: '1.5rem',
      border: `1px solid ${colors.border}`,
      textAlign: 'center' as const
    },
    statLabel: {
      fontSize: '0.7rem',
      textTransform: 'uppercase' as const,
      letterSpacing: '1px',
      color: colors.textMuted,
      marginBottom: '0.75rem',
      fontWeight: '600'
    },
    statValue: {
      fontSize: '2rem',
      fontWeight: '800',
      background: 'linear-gradient(135deg, #5b8def 0%, #8b5cf6 100%)',
      WebkitBackgroundClip: 'text',
      WebkitTextFillColor: 'transparent'
    }
  }

  console.log('Render - dataLoading:', dataLoading, 'error:', error, 'teams:', teams.length, 'games:', games.length)

  if (dataLoading) {
    return (
      <div style={styles.container}>
        <div style={{display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', flexDirection: 'column', gap: '1rem'}}>
          <div style={{fontSize: '3rem'}}>🏀</div>
          <div style={{fontSize: '1.5rem', fontWeight: '700'}}>Loading Real NBA Data...</div>
          <div style={{fontSize: '0.9rem', color: colors.textMuted}}>Fetching actual games from 2024-25 and 2025-26 seasons</div>
          <div style={{fontSize: '0.85rem', color: colors.primary, marginTop: '0.5rem'}}>First load may take 60-90 seconds</div>
          <div style={{fontSize: '0.75rem', color: colors.textMuted, marginTop: '1rem'}}>Check browser console (F12) for progress</div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div style={styles.container}>
        <div style={{display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', flexDirection: 'column', gap: '1rem'}}>
          <div style={{fontSize: '3rem'}}>⚠️</div>
          <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.danger}}>{error}</div>
          <button
            onClick={() => window.location.reload()}
            style={{...styles.button, width: 'auto', padding: '1rem 2rem', marginTop: '1rem'}}
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  const TABS = [
    { id: 'nba', label: 'NBA', icon: NBA_CONFIG.icon },
    { id: 'nfl', label: 'NFL', icon: NFL_CONFIG.icon }
  ]

  return (
    <div style={styles.container}>
      <style>
        {`
          @keyframes pulse {
            0%, 100% {
              opacity: 1;
            }
            50% {
              opacity: 0.5;
            }
          }
        `}
      </style>

      <h1 style={{
        fontSize: '2.5rem',
        fontWeight: '800',
        color: '#f3f4f6',
        marginBottom: '2rem',
        textAlign: 'center'
      }}>
        Sports Analytics Dashboard
      </h1>

      <TabNavigation
        tabs={TABS}
        activeTab={activeTab}
        onTabChange={setActiveTab}
      />

      {activeTab === 'nba' && (
        <div style={styles.grid}>
          {/* Left Panel */}
          <div style={styles.leftPanel}>
            <h2 style={styles.header}>
              <span>🏀</span>
              Game Predictor
            </h2>

          {games.length > 0 && (
            <div style={{fontSize: '0.75rem', color: colors.success, marginBottom: '0.75rem', textAlign: 'center', padding: '0.5rem', backgroundColor: 'rgba(16, 185, 129, 0.1)', borderRadius: '0.5rem', border: `1px solid rgba(16, 185, 129, 0.3)`}}>
              ✓ Loaded {games.length} real games from 2024-25 and 2025-26 NBA seasons
            </div>
          )}

          {/* Play-by-Play Data Status */}
          {playByPlayData && (
            <div style={{fontSize: '0.75rem', color: colors.success, marginBottom: '1.5rem', textAlign: 'center', padding: '0.5rem', backgroundColor: 'rgba(16, 185, 129, 0.1)', borderRadius: '0.5rem', border: `1px solid rgba(16, 185, 129, 0.3)`}}>
              ✓ {Object.keys(playByPlayData.games).length} games with real play-by-play data for accurate baselines
            </div>
          )}
          {!playByPlayData && (
            <div style={{fontSize: '0.75rem', color: '#f59e0b', marginBottom: '1.5rem', textAlign: 'center', padding: '0.5rem', backgroundColor: 'rgba(245, 158, 11, 0.1)', borderRadius: '0.5rem', border: `1px solid rgba(245, 158, 11, 0.3)`}}>
              ⚠️ No cached data. Visit <a href="/test-playbyplay.html" style={{color: '#5b8def'}}>test-playbyplay.html</a> to fetch historical data
            </div>
          )}

          {/* Live Games Section */}
          <div style={{marginBottom: '2rem'}}>
            <div style={{...styles.label, marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <span style={{width: '8px', height: '8px', backgroundColor: colors.danger, borderRadius: '50%', animation: 'pulse 2s infinite'}}></span>
                LIVE GAMES TODAY
              </div>
              {liveGames.length > 0 && (
                <span style={{fontSize: '0.65rem', color: colors.textMuted, fontWeight: '400'}}>
                  {liveGames.filter(g => g.statusNum === 2).length} live
                </span>
              )}
            </div>
            {liveGames.filter(g => g.statusNum !== 3).length > 0 ? (
              <div style={{display: 'flex', flexDirection: 'column', gap: '0.75rem', maxHeight: '300px', overflowY: 'auto'}}>
                {liveGames.filter(g => g.statusNum !== 3).map((game) => {
                  const getStatusText = () => {
                    if (game.statusNum === 1) return 'Not Started'
                    return `Q${game.period} ${game.clock}`
                  }

                  const isLive = game.statusNum === 2

                  return (
                    <div
                      key={game.gameId}
                      onClick={() => loadLiveGame(game)}
                      style={{
                        padding: '1rem',
                        backgroundColor: '#1a1f2e',
                        borderRadius: '0.75rem',
                        border: `1px solid ${isLive ? colors.danger : colors.border}`,
                        cursor: 'pointer',
                        transition: 'all 0.2s'
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.borderColor = colors.primary
                        e.currentTarget.style.transform = 'scale(1.02)'
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.borderColor = isLive ? colors.danger : colors.border
                        e.currentTarget.style.transform = 'scale(1)'
                      }}
                    >
                      <div style={{fontSize: '0.65rem', color: colors.textMuted, marginBottom: '0.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                        <span>{getStatusText()}</span>
                        {isLive && <span style={{color: colors.danger, fontWeight: '700'}}>LIVE</span>}
                      </div>
                      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem'}}>
                        <span style={{fontSize: '0.9rem', fontWeight: '600'}}>{game.visitorTeam.triCode}</span>
                        <span style={{fontSize: '1.25rem', fontWeight: '800', color: colors.text}}>{game.visitorTeam.score}</span>
                      </div>
                      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                        <span style={{fontSize: '0.9rem', fontWeight: '600'}}>{game.homeTeam.triCode}</span>
                        <span style={{fontSize: '1.25rem', fontWeight: '800', color: colors.text}}>{game.homeTeam.score}</span>
                      </div>
                      <div style={{marginTop: '0.5rem', fontSize: '0.65rem', color: colors.primary, textAlign: 'center'}}>
                        Click to load into predictor →
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div style={{padding: '1.5rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem', border: `1px solid ${colors.border}`, textAlign: 'center'}}>
                <div style={{fontSize: '2rem', marginBottom: '0.5rem'}}>📅</div>
                <div style={{fontSize: '0.85rem', color: colors.textMuted}}>No live or upcoming games</div>
                <div style={{fontSize: '0.7rem', color: colors.textMuted, marginTop: '0.25rem'}}>Check back on game days!</div>
              </div>
            )}
          </div>

          <div>
            <div style={styles.label}>HOME TEAM</div>
            <select
              style={styles.select}
              value={homeTeam || ''}
              onChange={(e) => setHomeTeam(Number(e.target.value) || null)}
            >
              <option value="">Select home team</option>
              {teams.map(team => (
                <option key={team.id} value={team.id}>
                  {team.city} {team.name} ({team.abbreviation})
                </option>
              ))}
            </select>
          </div>

          <div>
            <div style={styles.label}>VISITOR TEAM</div>
            <select
              style={styles.select}
              value={visitorTeam || ''}
              onChange={(e) => setVisitorTeam(Number(e.target.value) || null)}
            >
              <option value="">Select visitor team</option>
              {teams.map(team => (
                <option key={team.id} value={team.id}>
                  {team.city} {team.name} ({team.abbreviation})
                </option>
              ))}
            </select>
          </div>

          {/* Team Stats and Matchup History */}
          {homeTeam && visitorTeam && (
            <div style={{marginBottom: '2rem'}}>
              <div style={{...styles.label, marginBottom: '1rem'}}>TEAM INSIGHTS</div>

              {/* Team Comparison */}
              <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1rem'}}>
                <div style={{padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem', border: `1px solid ${colors.border}`}}>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem', textTransform: 'uppercase'}}>
                    {teams.find(t => t.id === homeTeam)?.abbreviation} Stats
                  </div>
                  <div style={{display: 'flex', flexDirection: 'column', gap: '0.5rem', fontSize: '0.8rem'}}>
                    <div style={{display: 'flex', justifyContent: 'space-between'}}>
                      <span style={{color: colors.textMuted}}>Avg Scored:</span>
                      <span style={{color: colors.success, fontWeight: '600'}}>
                        {teamStats.get(homeTeam) ? teamStats.get(homeTeam)!.avgPointsScored.toFixed(1) : '--'}
                      </span>
                    </div>
                    <div style={{display: 'flex', justifyContent: 'space-between'}}>
                      <span style={{color: colors.textMuted}}>Avg Allowed:</span>
                      <span style={{color: colors.danger, fontWeight: '600'}}>
                        {teamStats.get(homeTeam) ? teamStats.get(homeTeam)!.avgPointsAllowed.toFixed(1) : '--'}
                      </span>
                    </div>
                    <div style={{display: 'flex', justifyContent: 'space-between'}}>
                      <span style={{color: colors.textMuted}}>Record:</span>
                      <span style={{fontWeight: '600'}}>
                        {teamStats.get(homeTeam) ? `${teamStats.get(homeTeam)!.wins}-${teamStats.get(homeTeam)!.losses}` : '0-0'}
                      </span>
                    </div>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span style={{color: colors.textMuted}}>Form:</span>
                      <div style={{display: 'flex', gap: '2px'}}>
                        {teamStats.get(homeTeam)?.recentForm.slice(-5).map((result, i) => (
                          <div
                            key={i}
                            style={{
                              width: '16px',
                              height: '16px',
                              borderRadius: '3px',
                              backgroundColor: result === 'W' ? colors.success : colors.danger,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontSize: '0.65rem',
                              fontWeight: '700',
                              color: 'white'
                            }}
                          >
                            {result}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                <div style={{padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem', border: `1px solid ${colors.border}`}}>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem', textTransform: 'uppercase'}}>
                    {teams.find(t => t.id === visitorTeam)?.abbreviation} Stats
                  </div>
                  <div style={{display: 'flex', flexDirection: 'column', gap: '0.5rem', fontSize: '0.8rem'}}>
                    <div style={{display: 'flex', justifyContent: 'space-between'}}>
                      <span style={{color: colors.textMuted}}>Avg Scored:</span>
                      <span style={{color: colors.success, fontWeight: '600'}}>
                        {teamStats.get(visitorTeam) ? teamStats.get(visitorTeam)!.avgPointsScored.toFixed(1) : '--'}
                      </span>
                    </div>
                    <div style={{display: 'flex', justifyContent: 'space-between'}}>
                      <span style={{color: colors.textMuted}}>Avg Allowed:</span>
                      <span style={{color: colors.danger, fontWeight: '600'}}>
                        {teamStats.get(visitorTeam) ? teamStats.get(visitorTeam)!.avgPointsAllowed.toFixed(1) : '--'}
                      </span>
                    </div>
                    <div style={{display: 'flex', justifyContent: 'space-between'}}>
                      <span style={{color: colors.textMuted}}>Record:</span>
                      <span style={{fontWeight: '600'}}>
                        {teamStats.get(visitorTeam) ? `${teamStats.get(visitorTeam)!.wins}-${teamStats.get(visitorTeam)!.losses}` : '0-0'}
                      </span>
                    </div>
                    <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
                      <span style={{color: colors.textMuted}}>Form:</span>
                      <div style={{display: 'flex', gap: '2px'}}>
                        {teamStats.get(visitorTeam)?.recentForm.slice(-5).map((result, i) => (
                          <div
                            key={i}
                            style={{
                              width: '16px',
                              height: '16px',
                              borderRadius: '3px',
                              backgroundColor: result === 'W' ? colors.success : colors.danger,
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              fontSize: '0.65rem',
                              fontWeight: '700',
                              color: 'white'
                            }}
                          >
                            {result}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Matchup History */}
              {matchupHistory && (
                <div style={{padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem', border: `1px solid ${colors.primary}`}}>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.75rem', textTransform: 'uppercase'}}>
                    Head-to-Head History
                  </div>
                  <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem'}}>
                    <div style={{textAlign: 'center', flex: 1}}>
                      <div style={{fontSize: '1.5rem', fontWeight: '800', color: colors.primary}}>
                        {matchupHistory.homeWins}
                      </div>
                      <div style={{fontSize: '0.65rem', color: colors.textMuted}}>
                        {teams.find(t => t.id === homeTeam)?.abbreviation} Wins
                      </div>
                    </div>
                    <div style={{fontSize: '0.75rem', color: colors.textMuted, padding: '0 1rem'}}>vs</div>
                    <div style={{textAlign: 'center', flex: 1}}>
                      <div style={{fontSize: '1.5rem', fontWeight: '800', color: colors.accent}}>
                        {matchupHistory.visitorWins}
                      </div>
                      <div style={{fontSize: '0.65rem', color: colors.textMuted}}>
                        {teams.find(t => t.id === visitorTeam)?.abbreviation} Wins
                      </div>
                    </div>
                  </div>
                  <div style={{fontSize: '0.75rem', color: colors.textMuted, marginBottom: '0.5rem'}}>
                    Avg in {matchupHistory.gamesPlayed} matchups: {matchupHistory.avgPointsHome.toFixed(1)} - {matchupHistory.avgPointsVisitor.toFixed(1)}
                  </div>
                  {matchupHistory.recentGames.length > 0 && (
                    <div>
                      <div style={{fontSize: '0.65rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Recent Games:</div>
                      <div style={{display: 'flex', gap: '4px', flexWrap: 'wrap'}}>
                        {matchupHistory.recentGames.map((game, i) => (
                          <div
                            key={i}
                            style={{
                              fontSize: '0.7rem',
                              padding: '4px 6px',
                              borderRadius: '4px',
                              backgroundColor: game.winner === 'home' ? 'rgba(91, 141, 239, 0.2)' : 'rgba(139, 92, 246, 0.2)',
                              border: `1px solid ${game.winner === 'home' ? 'rgba(91, 141, 239, 0.4)' : 'rgba(139, 92, 246, 0.4)'}`,
                              fontWeight: '600'
                            }}
                          >
                            {game.homeScore}-{game.visitorScore}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div style={{marginTop: '2rem', marginBottom: '1rem'}}>
            <div style={styles.label}>LIVE GAME STATE</div>
          </div>

          <div style={styles.inputGrid}>
            <div>
              <div style={{...styles.label, fontSize: '0.65rem'}}>QUARTER</div>
              <select
                style={styles.input}
                value={gameState.quarter}
                onChange={(e) => setGameState({...gameState, quarter: Number(e.target.value)})}
              >
                <option value={1}>Q1</option>
                <option value={2}>Q2</option>
                <option value={3}>Q3</option>
                <option value={4}>Q4</option>
              </select>
            </div>
            <div>
              <div style={{...styles.label, fontSize: '0.65rem'}}>MINUTES</div>
              <input
                type="number"
                min="0"
                max="12"
                style={styles.input}
                value={gameState.minutesInQuarter}
                onChange={(e) => setGameState({...gameState, minutesInQuarter: Number(e.target.value)})}
              />
            </div>
          </div>

          <div style={styles.inputGrid}>
            <div>
              <div style={{...styles.label, fontSize: '0.65rem'}}>HOME SCORE</div>
              <input
                type="number"
                min="0"
                style={styles.input}
                value={gameState.homeScore}
                onChange={(e) => setGameState({...gameState, homeScore: Number(e.target.value)})}
              />
            </div>
            <div>
              <div style={{...styles.label, fontSize: '0.65rem'}}>AWAY SCORE</div>
              <input
                type="number"
                min="0"
                style={styles.input}
                value={gameState.awayScore}
                onChange={(e) => setGameState({...gameState, awayScore: Number(e.target.value)})}
              />
            </div>
          </div>

          <button
            style={styles.button}
            onClick={makePrediction}
            disabled={!homeTeam || !visitorTeam || loading}
            onMouseEnter={(e) => {
              if (!loading && homeTeam && visitorTeam) {
                e.currentTarget.style.transform = 'translateY(-2px)'
                e.currentTarget.style.boxShadow = '0 8px 30px rgba(91, 141, 239, 0.5)'
              }
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.transform = 'translateY(0)'
              e.currentTarget.style.boxShadow = '0 4px 20px rgba(91, 141, 239, 0.3)'
            }}
          >
            <span>🔮</span>
            {loading ? 'ANALYZING...' : 'PREDICT FINAL SCORE'}
          </button>

          {prediction && (
            <div style={{marginTop: '2rem', padding: '1.5rem', backgroundColor: '#1a1f2e', borderRadius: '1rem', border: `1px solid ${colors.border}`}}>
              <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem', textTransform: 'uppercase', fontWeight: '600'}}>
                Predicted Final
              </div>
              <div style={{fontSize: '2.5rem', fontWeight: '800', background: 'linear-gradient(135deg, #5b8def 0%, #8b5cf6 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', marginBottom: '0.5rem'}}>
                {prediction.predictedTotal}
              </div>
              <div style={{fontSize: '0.85rem', color: colors.success, fontWeight: '600'}}>
                {Math.round(prediction.confidence * 100)}% Confidence
              </div>
              <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginTop: '1.5rem'}}>
                <div>
                  <div style={{fontSize: '0.65rem', color: colors.textMuted, marginBottom: '0.5rem'}}>{prediction.homeTeam}</div>
                  <div style={{fontSize: '1.75rem', fontWeight: '700', color: colors.primary}}>{prediction.predictedFinalHomeScore}</div>
                </div>
                <div>
                  <div style={{fontSize: '0.65rem', color: colors.textMuted, marginBottom: '0.5rem'}}>{prediction.visitorTeam}</div>
                  <div style={{fontSize: '1.75rem', fontWeight: '700', color: colors.accent}}>{prediction.predictedFinalAwayScore}</div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Panel */}
        <div style={styles.rightPanel}>
          {/* Chart */}
          <div style={styles.chartCard}>
            <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem'}}>
              <h3 style={{...styles.chartHeader, marginBottom: 0}}>
                <span>📊</span>
                Live Score Trajectory Analysis
              </h3>
              <div style={{display: 'flex', gap: '0.5rem', alignItems: 'center'}}>
                <span style={{fontSize: '0.75rem', color: colors.textMuted}}>
                  Zoom: {zoomLevel.toFixed(1)}x
                </span>
                <button
                  onClick={zoomIn}
                  style={{
                    padding: '0.5rem 0.75rem',
                    backgroundColor: '#1a1f2e',
                    border: `1px solid ${colors.border}`,
                    borderRadius: '0.5rem',
                    color: colors.text,
                    fontSize: '0.9rem',
                    cursor: 'pointer',
                    fontWeight: '700'
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.borderColor = colors.primary}
                  onMouseLeave={(e) => e.currentTarget.style.borderColor = colors.border}
                  title="Zoom In"
                >
                  +
                </button>
                <button
                  onClick={zoomOut}
                  style={{
                    padding: '0.5rem 0.75rem',
                    backgroundColor: '#1a1f2e',
                    border: `1px solid ${colors.border}`,
                    borderRadius: '0.5rem',
                    color: colors.text,
                    fontSize: '0.9rem',
                    cursor: 'pointer',
                    fontWeight: '700'
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.borderColor = colors.primary}
                  onMouseLeave={(e) => e.currentTarget.style.borderColor = colors.border}
                  title="Zoom Out"
                >
                  −
                </button>
                <button
                  onClick={resetZoom}
                  style={{
                    padding: '0.5rem 1rem',
                    backgroundColor: '#1a1f2e',
                    border: `1px solid ${colors.border}`,
                    borderRadius: '0.5rem',
                    color: colors.text,
                    fontSize: '0.75rem',
                    cursor: 'pointer',
                    fontWeight: '600'
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.borderColor = colors.primary}
                  onMouseLeave={(e) => e.currentTarget.style.borderColor = colors.border}
                >
                  Reset
                </button>
              </div>
            </div>
            <div style={{fontSize: '0.8rem', color: colors.textMuted, marginBottom: '1rem'}}>
              Click & drag to select area to zoom • Ctrl+drag to pan
            </div>
            <div style={{position: 'relative', height: '600px', overflow: 'hidden', border: `1px solid ${colors.border}`, borderRadius: '0.5rem'}}>
              <svg
                width="100%"
                height="100%"
                viewBox={`${-panOffset.x / zoomLevel} ${-panOffset.y / zoomLevel} ${700 / zoomLevel} ${600 / zoomLevel}`}
                preserveAspectRatio="xMidYMid meet"
                onMouseMove={handleChartMouseMove}
                onMouseDown={handleChartMouseDown}
                onMouseUp={handleChartMouseUp}
                onMouseLeave={() => { setHoveredPoint(null); setIsDragging(false); setIsBoxSelecting(false) }}
                style={{cursor: isDragging ? 'grabbing' : isBoxSelecting ? 'crosshair' : 'default', userSelect: 'none'}}
              >
                <defs>
                  <linearGradient id="sigma3Grad" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.2" />
                    <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.05" />
                  </linearGradient>
                  <linearGradient id="sigma1Grad" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#5b8def" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="#5b8def" stopOpacity="0.1" />
                  </linearGradient>
                  <filter id="glow">
                    <feGaussianBlur stdDeviation="3" result="coloredBlur"/>
                    <feMerge>
                      <feMergeNode in="coloredBlur"/>
                      <feMergeNode in="SourceGraphic"/>
                    </feMerge>
                  </filter>
                </defs>

                {/* 3σ region */}
                <path
                  d={`M 60 ${540 - (chartData[0].threeStdLower / 240) * 480}
                      ${chartData.map((point, i) => `L ${60 + (i * 24)} ${540 - (point.threeStdLower / 240) * 480}`).join(' ')}
                      ${chartData.slice().reverse().map((point, i) => `L ${636 - (i * 24)} ${540 - (point.threeStdUpper / 240) * 480}`).join(' ')}
                      Z`}
                  fill="url(#sigma3Grad)"
                />

                {/* 1σ region */}
                <path
                  d={`M 60 ${540 - (chartData[0].oneStdLower / 240) * 480}
                      ${chartData.map((point, i) => `L ${60 + (i * 24)} ${540 - (point.oneStdLower / 240) * 480}`).join(' ')}
                      ${chartData.slice().reverse().map((point, i) => `L ${636 - (i * 24)} ${540 - (point.oneStdUpper / 240) * 480}`).join(' ')}
                      Z`}
                  fill="url(#sigma1Grad)"
                />

                {/* Expected line */}
                <path
                  d={`M 60 ${540 - (chartData[0].expected / 240) * 480} ${chartData.map((point, i) =>
                    `L ${60 + (i * 24)} ${540 - (point.expected / 240) * 480}`
                  ).join(' ')}`}
                  stroke="#5b8def"
                  strokeWidth="3"
                  fill="none"
                  filter="url(#glow)"
                />

                {/* Current game trajectory overlay */}
                {currentGameTrajectory.length > 0 && (
                  <path
                    d={currentGameTrajectory.map((point, index) => {
                      const x = 60 + (point.minute * 12)
                      const y = 540 - (point.cumulativePoints / 240) * 480
                      return index === 0 ? `M ${x} ${y}` : `L ${x} ${y}`
                    }).join(' ')}
                    stroke="#ef4444"
                    strokeWidth="3"
                    fill="none"
                    opacity="0.85"
                    filter="url(#glow)"
                  />
                )}

                {/* Current marker */}
                {currentGameTrajectory.length > 0 && (() => {
                  const currentPoint = currentGameTrajectory[currentGameTrajectory.length - 1]
                  const x = 60 + (currentPoint.minute * 12)
                  const y = 540 - (currentPoint.cumulativePoints / 240) * 480
                  return (
                    <g>
                      <circle
                        cx={x}
                        cy={y}
                        r="8"
                        fill="#ef4444"
                        stroke="#fff"
                        strokeWidth="2"
                        filter="url(#glow)"
                      />
                      <text
                        x={x}
                        y={y - 15}
                        textAnchor="middle"
                        fontSize="12"
                        fill="#ef4444"
                        fontWeight="bold"
                      >
                        {Math.round(currentPoint.cumulativePoints)}
                      </text>
                    </g>
                  )
                })()}

                {/* Prediction line */}
                {prediction && currentGameTrajectory.length > 0 && (() => {
                  const currentPoint = currentGameTrajectory[currentGameTrajectory.length - 1]
                  const currentX = 60 + (currentPoint.minute * 12)
                  const currentY = 540 - (currentPoint.cumulativePoints / 240) * 480
                  const endX = 60 + (48 * 12) // End of game (48 minutes)
                  const endY = 540 - (prediction.predictedTotal / 240) * 480
                  return (
                    <g>
                      <line
                        x1={currentX}
                        y1={currentY}
                        x2={endX}
                        y2={endY}
                        stroke="#ef4444"
                        strokeWidth="3"
                        strokeDasharray="8,6"
                        opacity="0.7"
                        filter="url(#glow)"
                      />
                      <circle
                        cx={endX}
                        cy={endY}
                        r="6"
                        fill="#ef4444"
                        stroke="#fff"
                        strokeWidth="2"
                        opacity="0.7"
                      />
                      <text
                        x={endX}
                        y={endY - 15}
                        textAnchor="middle"
                        fontSize="11"
                        fill="#ef4444"
                        fontWeight="bold"
                        opacity="0.9"
                      >
                        {Math.round(prediction.predictedTotal)}
                      </text>
                    </g>
                  )
                })()}

                {/* Grid lines */}
                {[240, 200, 160, 120, 80, 40].map((val) => (
                  <line
                    key={val}
                    x1="60"
                    y1={540 - (val / 240) * 480}
                    x2="636"
                    y2={540 - (val / 240) * 480}
                    stroke={colors.border}
                    strokeWidth="1"
                    strokeDasharray="4,4"
                    opacity="0.3"
                  />
                ))}

                {/* Y-axis */}
                {[240, 200, 160, 120, 80, 40, 0].map((val, i) => (
                  <text key={val} x="45" y={60 + (i * 80)} fontSize="12" fill={colors.textMuted} textAnchor="end">{val}</text>
                ))}

                {/* X-axis */}
                {[0, 12, 24, 36, 48].map((val, i) => (
                  <text key={val} x={60 + (i * 144)} y="575" fontSize="12" fill={colors.textMuted} textAnchor="middle">{val}</text>
                ))}

                {/* Axis labels */}
                <text
                  x="20"
                  y="300"
                  fontSize="13"
                  fill={colors.text}
                  textAnchor="middle"
                  transform="rotate(-90 20 300)"
                  fontWeight="600"
                >
                  Total Points
                </text>
                <text
                  x="348"
                  y="595"
                  fontSize="13"
                  fill={colors.text}
                  textAnchor="middle"
                  fontWeight="600"
                >
                  Game Time (minutes)
                </text>

                {/* Box selection visual */}
                {isBoxSelecting && (
                  <rect
                    x={Math.min(boxStart.x, boxEnd.x)}
                    y={Math.min(boxStart.y, boxEnd.y)}
                    width={Math.abs(boxEnd.x - boxStart.x)}
                    height={Math.abs(boxEnd.y - boxStart.y)}
                    fill="rgba(91, 141, 239, 0.2)"
                    stroke={colors.primary}
                    strokeWidth="2"
                    strokeDasharray="5,5"
                  />
                )}
              </svg>
            </div>

            {/* Data source indicator */}
            <div style={{fontSize: '0.75rem', color: colors.textMuted, textAlign: 'center', marginTop: '1rem', marginBottom: '0.5rem'}}>
              {playByPlayData && Object.keys(playByPlayData.games).length > 0
                ? `📊 Statistics from ${Object.keys(playByPlayData.games).length} games (localStorage cache)`
                : `⚠️ Statistics from ${seasonStats.length} games (API fallback)`}
            </div>

            <div style={{display: 'flex', justifyContent: 'center', gap: '2rem', marginTop: '0.5rem', fontSize: '0.85rem', flexWrap: 'wrap'}}>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <div style={{width: '24px', height: '3px', background: '#5b8def', borderRadius: '2px'}}></div>
                <span>Expected (μ={Math.round(statisticalAnalysis.mean)})</span>
              </div>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <div style={{width: '24px', height: '14px', background: 'rgba(91, 141, 239, 0.25)', borderRadius: '2px', border: '1px solid rgba(91, 141, 239, 0.4)'}}></div>
                <span>±1σ Range</span>
              </div>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <div style={{width: '24px', height: '14px', background: 'rgba(139, 92, 246, 0.15)', borderRadius: '2px', border: '1px solid rgba(139, 92, 246, 0.3)'}}></div>
                <span>±3σ Range</span>
              </div>
              {currentGameTrajectory.length > 0 && (
                <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                  <div style={{width: '24px', height: '3px', background: '#ef4444', borderRadius: '2px', opacity: '0.85'}}></div>
                  <span>Current Game (Real Play-by-Play)</span>
                </div>
              )}
              {prediction && currentGameTrajectory.length > 0 && (
                <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                  <div style={{width: '24px', height: '3px', background: '#ef4444', borderRadius: '2px', opacity: '0.7', borderTop: '3px dashed #ef4444'}}></div>
                  <span>Predicted Final</span>
                </div>
              )}
            </div>
          </div>

          {/* Prediction Movement Panel */}
          {prediction && (
            <div style={{
              backgroundColor: colors.cardBg,
              borderRadius: '1.5rem',
              padding: '1.5rem 2rem',
              border: `1px solid ${colors.border}`
            }}>
              <div style={{
                fontSize: '0.75rem',
                fontWeight: '700',
                textTransform: 'uppercase' as const,
                letterSpacing: '1px',
                color: colors.textMuted,
                marginBottom: '1rem',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}>
                <span>Prediction Movement</span>
                <span style={{ fontWeight: '400', fontSize: '0.65rem' }}>
                  {predictionHistory.length} prediction{predictionHistory.length !== 1 ? 's' : ''} recorded
                </span>
              </div>
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(5, 1fr)',
                gap: '1rem'
              }}>
                {[
                  { label: 'Last 1 Pred', value: predictionDeltas?.last1Pred ?? null },
                  { label: 'Last 3 Preds', value: predictionDeltas?.last3Preds ?? null },
                  { label: 'Last 1 Min', value: predictionDeltas?.last1Min ?? null },
                  { label: 'Last 3 Min', value: predictionDeltas?.last3Min ?? null },
                  { label: 'Last 5 Min', value: predictionDeltas?.last5Min ?? null },
                ].map((item) => {
                  const displayValue = item.value === null || item.value === undefined
                    ? '--'
                    : item.value === 0
                      ? '0'
                      : (item.value > 0 ? '+' : '') + item.value.toFixed(1)
                  const displayColor = item.value === null || item.value === undefined || item.value === 0
                    ? colors.textMuted
                    : item.value > 0
                      ? colors.success
                      : colors.danger
                  return (
                    <div key={item.label} style={{ textAlign: 'center' }}>
                      <div style={{
                        fontSize: '0.65rem',
                        fontWeight: '600',
                        textTransform: 'uppercase' as const,
                        letterSpacing: '0.5px',
                        color: colors.textMuted,
                        marginBottom: '0.5rem'
                      }}>
                        {item.label}
                      </div>
                      <div style={{
                        fontSize: '1.5rem',
                        fontWeight: '800',
                        color: displayColor
                      }}>
                        {displayValue}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Stats Grid */}
          <div style={styles.statsGrid}>
            <div style={styles.statCard}>
              <div style={styles.statLabel}>Season Average</div>
              <div style={styles.statValue}>{Math.round(statisticalAnalysis.mean)}</div>
            </div>
            <div style={styles.statCard}>
              <div style={styles.statLabel}>Std Deviation</div>
              <div style={styles.statValue}>{Math.round(statisticalAnalysis.standardDeviation)}</div>
            </div>
            <div style={styles.statCard}>
              <div style={styles.statLabel}>Scoring Pace</div>
              <div style={styles.statValue}>{gameState.homeScore + gameState.awayScore > 0 ? Math.round(((gameState.homeScore + gameState.awayScore) / ((gameState.quarter - 1 + gameState.minutesInQuarter / 12) / 4)) || 0) : '--'}</div>
            </div>
            <div style={styles.statCard}>
              <div style={styles.statLabel}>Game Progress</div>
              <div style={styles.statValue}>{Math.round(((gameState.quarter - 1) * 12 + gameState.minutesInQuarter) / 48 * 100)}%</div>
            </div>
          </div>

          {/* Additional Stats */}
          <div style={{display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem'}}>
            <div style={styles.chartCard}>
              <h4 style={{fontSize: '1rem', fontWeight: '700', marginBottom: '1.5rem'}}>Statistical Ranges</h4>
              <div style={{display: 'flex', flexDirection: 'column', gap: '1rem'}}>
                <div>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>68% of Games (±1σ)</div>
                  <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.primary}}>
                    {Math.round(statisticalAnalysis.oneStdRange[0])} - {Math.round(statisticalAnalysis.oneStdRange[1])}
                  </div>
                </div>
                <div>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>95% of Games (±2σ)</div>
                  <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.accent}}>
                    {Math.round(statisticalAnalysis.mean - 2 * statisticalAnalysis.standardDeviation)} - {Math.round(statisticalAnalysis.mean + 2 * statisticalAnalysis.standardDeviation)}
                  </div>
                </div>
                <div>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>99.7% of Games (±3σ)</div>
                  <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.success}}>
                    {Math.round(statisticalAnalysis.threeStdRange[0])} - {Math.round(statisticalAnalysis.threeStdRange[1])}
                  </div>
                </div>
              </div>
            </div>

            <div style={styles.chartCard}>
              <h4 style={{fontSize: '1rem', fontWeight: '700', marginBottom: '1.5rem'}}>Scoring Metrics</h4>
              <div style={{display: 'flex', flexDirection: 'column', gap: '1rem'}}>
                <div>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Current Total</div>
                  <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.text}}>
                    {gameState.homeScore + gameState.awayScore} points
                  </div>
                </div>
                <div>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Expected at This Time</div>
                  <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.text}}>
                    {Math.round(statisticalAnalysis.mean * (((gameState.quarter - 1) * 12 + gameState.minutesInQuarter) / 48))} points
                  </div>
                </div>
                <div>
                  <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Variance from Expected</div>
                  <div style={{fontSize: '1.5rem', fontWeight: '700', color: (gameState.homeScore + gameState.awayScore) > Math.round(statisticalAnalysis.mean * (((gameState.quarter - 1) * 12 + gameState.minutesInQuarter) / 48)) ? colors.success : colors.danger}}>
                    {gameState.homeScore + gameState.awayScore > 0 ? ((gameState.homeScore + gameState.awayScore) - Math.round(statisticalAnalysis.mean * (((gameState.quarter - 1) * 12 + gameState.minutesInQuarter) / 48)) > 0 ? '+' : '') + ((gameState.homeScore + gameState.awayScore) - Math.round(statisticalAnalysis.mean * (((gameState.quarter - 1) * 12 + gameState.minutesInQuarter) / 48))) : '--'}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Points Per Minute Analysis */}
          <div style={styles.chartCard}>
            <h3 style={styles.chartHeader}>
              <span>⏱️</span>
              Points Per Minute Analysis
            </h3>
            <div style={{fontSize: '0.85rem', color: colors.textMuted, marginBottom: '1.5rem'}}>
              {playByPlayData && Object.keys(playByPlayData.games).length > 0
                ? `📊 REAL baseline from ${Object.keys(playByPlayData.games).length} games with play-by-play data`
                : `Simulated baseline from ${games.length} historical game totals`}
              {' • Red line shows play-by-play data from current game'}
            </div>
            <div style={{position: 'relative', height: '350px', overflowX: 'auto'}}>
              <svg width="100%" height="100%" viewBox="0 0 1000 350" preserveAspectRatio="xMidYMid meet">
                <defs>
                  <linearGradient id="minuteStdDevGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#5b8def" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="#5b8def" stopOpacity="0.1" />
                  </linearGradient>
                  <linearGradient id="minute3StdDevGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                    <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.2" />
                    <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.05" />
                  </linearGradient>
                </defs>

                {/* Grid lines */}
                {[0, 2, 4, 6, 8, 10].map((val) => (
                  <g key={val}>
                    <line
                      x1="60"
                      y1={300 - (val * 30)}
                      x2="960"
                      y2={300 - (val * 30)}
                      stroke={colors.border}
                      strokeWidth="1"
                      strokeDasharray="4,4"
                    />
                    <text
                      x="45"
                      y={305 - (val * 30)}
                      fontSize="11"
                      fill={colors.textMuted}
                      textAnchor="end"
                    >
                      {val}
                    </text>
                  </g>
                ))}

                {/* 3 Standard deviation area */}
                <path
                  d={`M 60 ${300 - Math.min((pointsPerMinuteStats[0]?.threeStdLowerBound || 0), 10) * 30}
                      ${pointsPerMinuteStats.map((stat, i) =>
                        `L ${60 + (i * 18.75)} ${300 - Math.min(stat.threeStdLowerBound, 10) * 30}`
                      ).join(' ')}
                      ${pointsPerMinuteStats.slice().reverse().map((stat, i) =>
                        `L ${960 - (i * 18.75)} ${300 - Math.min(stat.threeStdUpperBound, 10) * 30}`
                      ).join(' ')}
                      Z`}
                  fill="url(#minute3StdDevGrad)"
                />

                {/* 1 Standard deviation area */}
                <path
                  d={`M 60 ${300 - Math.min((pointsPerMinuteStats[0]?.lowerBound || 0), 10) * 30}
                      ${pointsPerMinuteStats.map((stat, i) =>
                        `L ${60 + (i * 18.75)} ${300 - Math.min(stat.lowerBound, 10) * 30}`
                      ).join(' ')}
                      ${pointsPerMinuteStats.slice().reverse().map((stat, i) =>
                        `L ${960 - (i * 18.75)} ${300 - Math.min(stat.upperBound, 10) * 30}`
                      ).join(' ')}
                      Z`}
                  fill="url(#minuteStdDevGrad)"
                />

                {/* Average line */}
                <path
                  d={`M 60 ${300 - Math.min((pointsPerMinuteStats[0]?.avgPoints || 0), 10) * 30}
                      ${pointsPerMinuteStats.map((stat, i) =>
                        `L ${60 + (i * 18.75)} ${300 - Math.min(stat.avgPoints, 10) * 30}`
                      ).join(' ')}`}
                  stroke="#5b8def"
                  strokeWidth="3"
                  fill="none"
                  filter="url(#glow)"
                />

                {/* Current game PPM line */}
                {currentGameMinuteByMinute.length > 0 && (
                  <path
                    d={`M 60 ${300 - Math.min((currentGameMinuteByMinute[0]?.points || 0), 10) * 30}
                        ${currentGameMinuteByMinute.map((minuteData, i) =>
                          `L ${60 + ((minuteData.minute - 1) * 18.75)} ${300 - Math.min(minuteData.points, 10) * 30}`
                        ).join(' ')}`}
                    stroke="#ef4444"
                    strokeWidth="3"
                    fill="none"
                    opacity="0.85"
                    filter="url(#glow)"
                  />
                )}

                {/* X-axis labels (every 6 minutes) */}
                {[0, 6, 12, 18, 24, 30, 36, 42, 48].map((minute) => (
                  <g key={minute}>
                    <line
                      x1={60 + ((minute - 1) * 18.75)}
                      y1="300"
                      x2={60 + ((minute - 1) * 18.75)}
                      y2="305"
                      stroke={colors.textMuted}
                      strokeWidth="1"
                    />
                    <text
                      x={60 + ((minute - 1) * 18.75)}
                      y="320"
                      fontSize="11"
                      fill={colors.textMuted}
                      textAnchor="middle"
                    >
                      {minute === 0 ? 1 : minute}
                    </text>
                  </g>
                ))}

                {/* Axis labels */}
                <text
                  x="30"
                  y="150"
                  fontSize="12"
                  fill={colors.text}
                  textAnchor="middle"
                  transform="rotate(-90 30 150)"
                  fontWeight="600"
                >
                  Points Scored
                </text>
                <text
                  x="510"
                  y="340"
                  fontSize="12"
                  fill={colors.text}
                  textAnchor="middle"
                  fontWeight="600"
                >
                  Game Minute
                </text>
              </svg>
            </div>

            {/* Legend */}
            <div style={{display: 'flex', justifyContent: 'center', gap: '2rem', marginTop: '1rem', fontSize: '0.85rem', flexWrap: 'wrap'}}>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <div style={{width: '24px', height: '3px', background: '#5b8def', borderRadius: '2px'}}></div>
                <span>Average Points/Minute</span>
              </div>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <div style={{width: '24px', height: '14px', background: 'rgba(91, 141, 239, 0.25)', borderRadius: '2px', border: '1px solid rgba(91, 141, 239, 0.4)'}}></div>
                <span>±1σ Range</span>
              </div>
              <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                <div style={{width: '24px', height: '14px', background: 'rgba(139, 92, 246, 0.15)', borderRadius: '2px', border: '1px solid rgba(139, 92, 246, 0.3)'}}></div>
                <span>±3σ Range</span>
              </div>
              {currentGameMinuteByMinute.length > 0 && (
                <div style={{display: 'flex', alignItems: 'center', gap: '0.5rem'}}>
                  <div style={{width: '24px', height: '3px', background: '#ef4444', borderRadius: '2px', opacity: '0.85'}}></div>
                  <span>Current Game (Real Play-by-Play)</span>
                </div>
              )}
            </div>

            {/* Stats */}
            <div style={{display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1rem', marginTop: '1.5rem'}}>
              <div style={{textAlign: 'center', padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem'}}>
                <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Avg Points/Min</div>
                <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.primary}}>
                  {pointsPerMinuteStats.length > 0
                    ? (pointsPerMinuteStats.reduce((sum, stat) => sum + stat.avgPoints, 0) / pointsPerMinuteStats.length).toFixed(2)
                    : '--'}
                </div>
              </div>
              <div style={{textAlign: 'center', padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem'}}>
                <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Peak Minute</div>
                <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.success}}>
                  {pointsPerMinuteStats.length > 0
                    ? pointsPerMinuteStats.reduce((max, stat) => stat.avgPoints > max.avgPoints ? stat : max).minute
                    : '--'}
                </div>
              </div>
              <div style={{textAlign: 'center', padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem'}}>
                <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Slowest Minute</div>
                <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.textMuted}}>
                  {pointsPerMinuteStats.length > 0
                    ? pointsPerMinuteStats.reduce((min, stat) => stat.avgPoints < min.avgPoints ? stat : min).minute
                    : '--'}
                </div>
              </div>
              <div style={{textAlign: 'center', padding: '1rem', backgroundColor: '#1a1f2e', borderRadius: '0.75rem'}}>
                <div style={{fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem'}}>Avg Std Dev</div>
                <div style={{fontSize: '1.5rem', fontWeight: '700', color: colors.accent}}>
                  {pointsPerMinuteStats.length > 0
                    ? (pointsPerMinuteStats.reduce((sum, stat) => sum + stat.stdDev, 0) / pointsPerMinuteStats.length).toFixed(2)
                    : '--'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      )}

      {activeTab === 'nfl' && <NFLDashboard />}
    </div>
  )
}

export default App