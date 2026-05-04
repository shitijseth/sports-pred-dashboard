import { useState, useEffect, useMemo } from 'react'
import { nflApi } from '../../services/nflApi'
import type { Team, Game, LiveGame } from '../../types/nfl'
import { NFL_CONFIG } from '../../config/nflConfig'
import { makePrediction } from '../../utils/predictionEngine'
import { calculateStatistics } from '../../utils/statisticalAnalysis'

interface GameState {
  quarter: number
  minutesInQuarter: number
  homeScore: number
  awayScore: number
  quarterScores?: number[]
  gameId?: string
}

interface PredictionResult {
  homeTeam: string
  visitorTeam: string
  predictedFinalHomeScore: number
  predictedFinalAwayScore: number
  predictedTotal: number
  confidence: number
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
  twoStdRange: [number, number]
  threeStdRange: [number, number]
}

export function NFLDashboard() {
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

  // Zoom and pan state for trajectory chart
  const [zoomLevel, setZoomLevel] = useState(1)
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 })
  const [isBoxSelecting, setIsBoxSelecting] = useState(false)
  const [boxStart, setBoxStart] = useState({ x: 0, y: 0 })
  const [boxEnd, setBoxEnd] = useState({ x: 0, y: 0 })

  // Fetch teams and games on mount
  useEffect(() => {
    const fetchData = async () => {
      try {
        setDataLoading(true)
        setError(null)

        console.log('Fetching NFL teams...')
        const teamsData = await nflApi.getTeams()
        console.log('NFL Teams fetched:', teamsData.length)
        setTeams(teamsData)

        console.log('Fetching NFL games...')
        const [games2024, games2025] = await Promise.all([
          nflApi.getGames(2024, 1, 1000),
          nflApi.getGames(2025, 1, 1000)
        ])

        console.log('2024-25 season games:', games2024.data.length)
        console.log('2025-26 season games:', games2025.data.length)

        const allGames = [...games2024.data, ...games2025.data]
        const filteredGames = allGames.filter(g => g.home_team_score > 0 && g.visitor_team_score > 0)
        console.log('Total NFL games from both seasons:', filteredGames.length)
        setGames(filteredGames)

      } catch (err: any) {
        console.error('Error fetching NFL data:', err)
        setError('Failed to load NFL data. Please check your internet connection and try again.')
      } finally {
        setDataLoading(false)
      }
    }

    fetchData()
  }, [])

  // Fetch today's live games
  const fetchLiveGames = async () => {
    try {
      const todaysGames = await nflApi.getTodaysGames()
      console.log('Fetched live NFL games:', todaysGames)
      setLiveGames(todaysGames || [])

      if (gameState.gameId) {
        const updatedGame = todaysGames.find(g => g.gameId === gameState.gameId)
        if (updatedGame) {
          let minutesElapsed = 0
          if (updatedGame.clock && updatedGame.clock.includes(':')) {
            const clockParts = updatedGame.clock.split(':')
            const minutesRemaining = parseInt(clockParts[0]) || 0
            minutesElapsed = Math.max(0, 15 - minutesRemaining) // NFL: 15 min quarters
          } else if (updatedGame.period > 0) {
            minutesElapsed = 15
          }

          setGameState(prev => ({
            ...prev,
            quarter: updatedGame.period > 0 ? updatedGame.period : 1,
            minutesInQuarter: minutesElapsed,
            homeScore: updatedGame.homeTeam.score,
            awayScore: updatedGame.visitorTeam.score
          }))
        }
      }
    } catch (err) {
      console.error('Error fetching live NFL games:', err)
      setLiveGames([])
    }
  }

  useEffect(() => {
    if (!dataLoading) {
      fetchLiveGames()
      const interval = setInterval(fetchLiveGames, 5000)
      return () => clearInterval(interval)
    }
  }, [dataLoading])

  // Auto-refresh play-by-play data
  useEffect(() => {
    if (!gameState.gameId) return

    const refreshPlayByPlay = async () => {
      try {
        const minuteData = await nflApi.getPlayByPlay(gameState.gameId!)
        setLiveGameMinuteData(minuteData)
      } catch (err) {
        console.error('Error fetching play-by-play:', err)
      }
    }

    refreshPlayByPlay()
    const interval = setInterval(refreshPlayByPlay, 5000)
    return () => clearInterval(interval)
  }, [gameState.gameId])

  // Auto-update prediction when game state changes
  useEffect(() => {
    if (homeTeam && visitorTeam && (gameState.homeScore > 0 || gameState.awayScore > 0)) {
      const timeoutId = setTimeout(() => {
        makePredictionNFL()
      }, 500)
      return () => clearTimeout(timeoutId)
    }
  }, [gameState.homeScore, gameState.awayScore, gameState.quarter, gameState.minutesInQuarter])

  // Load a live game into the predictor
  const loadLiveGame = (game: LiveGame) => {
    const homeTeamData = teams.find(t => t.abbreviation === game.homeTeam.triCode)
    const visitorTeamData = teams.find(t => t.abbreviation === game.visitorTeam.triCode)

    if (!homeTeamData || !visitorTeamData) {
      console.error('Could not find teams:', game.homeTeam.triCode, game.visitorTeam.triCode)
      return
    }

    setHomeTeam(homeTeamData.id)
    setVisitorTeam(visitorTeamData.id)

    let minutesElapsed = 0
    if (game.clock && game.clock.includes(':')) {
      const clockParts = game.clock.split(':')
      const minutesRemaining = parseInt(clockParts[0]) || 0
      minutesElapsed = Math.max(0, 15 - minutesRemaining)
    }

    setGameState({
      quarter: game.period > 0 ? game.period : 1,
      minutesInQuarter: minutesElapsed,
      homeScore: game.homeTeam.score,
      awayScore: game.visitorTeam.score,
      gameId: game.gameId
    })
  }

  const seasonStats = useMemo(() => {
    return games.map(game => ({
      totalPoints: game.home_team_score + game.visitor_team_score,
      homeScore: game.home_team_score,
      awayScore: game.visitor_team_score
    }))
  }, [games])

  const statisticalAnalysis = useMemo(() => {
    if (seasonStats.length === 0) {
      return {
        mean: 45,
        standardDeviation: 12,
        oneStdRange: [33, 57] as [number, number],
        twoStdRange: [21, 69] as [number, number],
        threeStdRange: [9, 81] as [number, number]
      }
    }

    const totalPoints = seasonStats.map(game => game.totalPoints)
    return calculateStatistics(totalPoints)
  }, [seasonStats])

  const makePredictionNFL = () => {
    if (!homeTeam || !visitorTeam) return
    setLoading(true)

    setTimeout(() => {
      try {
        const homeTeamData = teams.find(t => t.id === homeTeam)
        const visitorTeamData = teams.find(t => t.id === visitorTeam)

        if (!homeTeamData || !visitorTeamData) {
          console.error('Teams not found:', homeTeam, visitorTeam)
          setLoading(false)
          return
        }

        const result = makePrediction({
          gameState,
          homeTeamName: `${homeTeamData.city} ${homeTeamData.name}`,
          visitorTeamName: `${visitorTeamData.city} ${visitorTeamData.name}`,
          historicalMean: statisticalAnalysis.mean,
          sportConfig: NFL_CONFIG
        })

        setPrediction(result)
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
    const currentTime = (gameState.quarter - 1) * 15 + gameState.minutesInQuarter

    for (let minute = 0; minute <= 60; minute += 2) {
      const gameProgress = minute / 60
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
        threeStdLower: Math.round(threeStdLower)
      })
    }

    return chartData
  }

  // Calculate points per minute statistics from historical games
  const pointsPerMinuteStats = useMemo(() => {
    if (games.length === 0) return []

    const minuteStats = []

    // For each minute 1-60, calculate avg points scored in that minute
    for (let minute = 1; minute <= 60; minute++) {
      const pointsInThisMinute: number[] = []

      // For each game, simulate points distribution
      games.forEach(game => {
        const totalPoints = game.home_team_score + game.visitor_team_score

        // Simulate realistic scoring pattern: slower start, faster middle, slower end
        // Use a normal distribution centered around minute 30
        const minuteFactor = 1 + 0.3 * Math.sin((minute - 1) * Math.PI / 60)
        const avgPointsPerMinute = totalPoints / 60
        const pointsThisMinute = avgPointsPerMinute * minuteFactor + (Math.random() - 0.5) * 1.0

        pointsInThisMinute.push(Math.max(0, pointsThisMinute))
      })

      // Calculate mean and standard deviation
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
  }, [games])

  // Current game's minute-by-minute points (for overlay on points per minute chart)
  const currentGameMinuteByMinute = useMemo(() => {
    return liveGameMinuteData
  }, [liveGameMinuteData])

  const teamStats = useMemo(() => {
    const stats = new Map<number, any>()

    teams.forEach(team => {
      stats.set(team.id, {
        gamesPlayed: 0,
        wins: 0,
        losses: 0,
        pointsScored: 0,
        pointsAllowed: 0,
        recentGames: [] as any[]
      })
    })

    games.forEach(game => {
      const homeStats = stats.get(game.home_team.id)
      const awayStats = stats.get(game.visitor_team.id)

      if (homeStats) {
        homeStats.gamesPlayed++
        homeStats.pointsScored += game.home_team_score
        homeStats.pointsAllowed += game.visitor_team_score
        if (game.home_team_score > game.visitor_team_score) homeStats.wins++
        else homeStats.losses++
        homeStats.recentGames.push({
          date: game.date,
          opponent: game.visitor_team.abbreviation,
          score: `${game.home_team_score}-${game.visitor_team_score}`,
          result: game.home_team_score > game.visitor_team_score ? 'W' : 'L'
        })
      }

      if (awayStats) {
        awayStats.gamesPlayed++
        awayStats.pointsScored += game.visitor_team_score
        awayStats.pointsAllowed += game.home_team_score
        if (game.visitor_team_score > game.home_team_score) awayStats.wins++
        else awayStats.losses++
        awayStats.recentGames.push({
          date: game.date,
          opponent: game.home_team.abbreviation,
          score: `${game.visitor_team_score}-${game.home_team_score}`,
          result: game.visitor_team_score > game.home_team_score ? 'W' : 'L'
        })
      }
    })

    stats.forEach(stat => {
      stat.recentGames.sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime())
      stat.recentGames = stat.recentGames.slice(0, 5)
    })

    return stats
  }, [teams, games])

  const matchupHistory = useMemo(() => {
    if (!homeTeam || !visitorTeam) return []

    return games
      .filter(g =>
        (g.home_team.id === homeTeam && g.visitor_team.id === visitorTeam) ||
        (g.home_team.id === visitorTeam && g.visitor_team.id === homeTeam)
      )
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 5)
  }, [homeTeam, visitorTeam, games])

  const currentGameTrajectory = useMemo(() => {
    const currentTotal = gameState.homeScore + gameState.awayScore
    const currentMinute = (gameState.quarter - 1) * 15 + gameState.minutesInQuarter

    if (currentTotal === 0 || currentMinute === 0) return []

    // Use real play-by-play data to create cumulative trajectory
    if (liveGameMinuteData.length > 0) {
      const trajectory = []
      let cumulativePoints = 0

      // Add starting point
      trajectory.push({
        minute: 0,
        points: 0
      })

      // Build cumulative points from minute-by-minute data up to current minute
      for (let i = 0; i < liveGameMinuteData.length && liveGameMinuteData[i].minute <= currentMinute; i++) {
        cumulativePoints += liveGameMinuteData[i].points
        trajectory.push({
          minute: liveGameMinuteData[i].minute,
          points: cumulativePoints
        })
      }

      // Ensure the final point matches the actual current score
      // This corrects for any discrepancies in play-by-play data
      if (trajectory.length > 0 && Math.abs(cumulativePoints - currentTotal) > 0.1) {
        console.log(`Adjusting NFL trajectory: play-by-play total=${cumulativePoints}, actual score=${currentTotal}`)

        // Replace the last point with the actual score
        trajectory[trajectory.length - 1] = {
          minute: currentMinute,
          points: currentTotal
        }
      }

      return trajectory
    }

    // Fallback: straight line if no play-by-play data
    return [
      { minute: 0, points: 0 },
      { minute: currentMinute, points: currentTotal }
    ]
  }, [gameState, liveGameMinuteData])

  const colors = {
    background: '#0a0e1a',
    cardBg: '#1a1f2e',
    border: '#1f2937',
    text: '#f3f4f6',
    textMuted: '#9ca3af',
    primary: NFL_CONFIG.primaryColor,
    accent: NFL_CONFIG.accentColor,
    success: '#10b981',
    warning: '#f59e0b',
    danger: '#ef4444'
  }

  const styles = {
    container: {
      minHeight: '100vh',
      backgroundColor: colors.background,
      padding: '2rem',
      color: colors.text
    },
    grid: {
      display: 'grid',
      gridTemplateColumns: '400px 1fr',
      gap: '2rem',
      alignItems: 'start'
    },
    leftPanel: {
      position: 'sticky' as const,
      top: '2rem'
    },
    header: {
      fontSize: '1.5rem',
      fontWeight: '700' as const,
      marginBottom: '1.5rem',
      display: 'flex',
      alignItems: 'center',
      gap: '0.75rem'
    },
    label: {
      fontSize: '0.75rem',
      fontWeight: '700' as const,
      textTransform: 'uppercase' as const,
      letterSpacing: '1px',
      marginBottom: '0.75rem',
      color: colors.textMuted
    },
    select: {
      width: '100%',
      padding: '1rem',
      backgroundColor: colors.cardBg,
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
      backgroundColor: colors.cardBg,
      border: `1px solid ${colors.border}`,
      borderRadius: '0.75rem',
      color: colors.text,
      fontSize: '0.95rem',
      outline: 'none'
    },
    button: {
      width: '100%',
      padding: '1.25rem',
      background: `linear-gradient(135deg, ${colors.primary} 0%, ${colors.accent} 100%)`,
      border: 'none',
      borderRadius: '0.75rem',
      color: 'white',
      fontSize: '1rem',
      fontWeight: '700' as const,
      cursor: 'pointer',
      transition: 'transform 0.2s, box-shadow 0.2s',
      marginTop: '1.5rem'
    },
    card: {
      backgroundColor: colors.cardBg,
      border: `1px solid ${colors.border}`,
      borderRadius: '1rem',
      padding: '1.5rem',
      marginBottom: '1.5rem'
    }
  }

  if (dataLoading) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column' as const,
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '60vh',
        gap: '1.5rem'
      }}>
        <div style={{
          width: '50px',
          height: '50px',
          border: '4px solid #1f2937',
          borderTop: `4px solid ${colors.primary}`,
          borderRadius: '50%',
          animation: 'spin 1s linear infinite'
        }}></div>
        <div style={{ fontSize: '1.1rem', color: colors.textMuted }}>
          Loading NFL data... This may take 60-90 seconds on first load.
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div style={{
        padding: '2rem',
        textAlign: 'center',
        color: colors.danger
      }}>
        {error}
      </div>
    )
  }

  // Zoom control functions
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

  // Chart interaction handlers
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

  const chartData = generateScoreChart()

  return (
    <div style={styles.grid}>
      {/* Left Panel */}
      <div style={styles.leftPanel}>
        <h2 style={styles.header}>
          <span>🏈</span>
          Game Predictor
        </h2>

        {games.length > 0 && (
          <div style={{
            fontSize: '0.75rem',
            color: colors.success,
            marginBottom: '1.5rem',
            textAlign: 'center',
            padding: '0.5rem',
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            borderRadius: '0.5rem',
            border: `1px solid rgba(16, 185, 129, 0.3)`
          }}>
            ✓ Loaded {games.length} real games from 2024-25 and 2025-26 NFL seasons
          </div>
        )}

        {/* Live Games Section */}
        <div style={{ marginBottom: '2rem' }}>
          <div style={styles.label}>LIVE NFL GAMES</div>
          <div style={{
            backgroundColor: colors.cardBg,
            border: `1px solid ${colors.border}`,
            borderRadius: '0.75rem',
            maxHeight: '300px',
            overflowY: 'auto' as const
          }}>
            {liveGames.length === 0 ? (
              <div style={{
                padding: '2rem',
                textAlign: 'center',
                color: colors.textMuted,
                fontSize: '0.875rem'
              }}>
                No live games today
              </div>
            ) : (
              liveGames.map(game => (
                <div
                  key={game.gameId}
                  onClick={() => loadLiveGame(game)}
                  style={{
                    padding: '1rem',
                    borderBottom: `1px solid ${colors.border}`,
                    cursor: 'pointer',
                    transition: 'background-color 0.2s'
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#252b3b'}
                  onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        {game.statusNum === 2 && (
                          <div style={{
                            width: '8px',
                            height: '8px',
                            borderRadius: '50%',
                            backgroundColor: colors.danger,
                            animation: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite'
                          }}></div>
                        )}
                        <span style={{ fontWeight: '600', fontSize: '0.9rem' }}>
                          {game.homeTeam.triCode} vs {game.visitorTeam.triCode}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: colors.textMuted, marginTop: '0.25rem' }}>
                        {game.statusNum === 1 && 'Not Started'}
                        {game.statusNum === 2 && `Q${game.period} - ${game.clock}`}
                        {game.statusNum === 3 && 'Final'}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '1rem', fontWeight: '700' }}>
                        {game.homeTeam.score} - {game.visitorTeam.score}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Team Selectors */}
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

        {/* Team Insights */}
        {homeTeam && visitorTeam && (
          <div style={styles.card}>
            <div style={{ fontSize: '0.875rem', fontWeight: '700', marginBottom: '1rem' }}>
              TEAM INSIGHTS
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', fontSize: '0.75rem' }}>
              <div>
                <div style={{ color: colors.textMuted, marginBottom: '0.5rem' }}>
                  {teams.find(t => t.id === homeTeam)?.abbreviation}
                </div>
                <div style={{ fontWeight: '600' }}>
                  Avg Scored: {(teamStats.get(homeTeam)?.pointsScored / teamStats.get(homeTeam)?.gamesPlayed || 0).toFixed(1)}
                </div>
                <div style={{ fontWeight: '600' }}>
                  Avg Allowed: {(teamStats.get(homeTeam)?.pointsAllowed / teamStats.get(homeTeam)?.gamesPlayed || 0).toFixed(1)}
                </div>
                <div style={{ fontWeight: '600' }}>
                  Record: {teamStats.get(homeTeam)?.wins}-{teamStats.get(homeTeam)?.losses}
                </div>
              </div>
              <div>
                <div style={{ color: colors.textMuted, marginBottom: '0.5rem' }}>
                  {teams.find(t => t.id === visitorTeam)?.abbreviation}
                </div>
                <div style={{ fontWeight: '600' }}>
                  Avg Scored: {(teamStats.get(visitorTeam)?.pointsScored / teamStats.get(visitorTeam)?.gamesPlayed || 0).toFixed(1)}
                </div>
                <div style={{ fontWeight: '600' }}>
                  Avg Allowed: {(teamStats.get(visitorTeam)?.pointsAllowed / teamStats.get(visitorTeam)?.gamesPlayed || 0).toFixed(1)}
                </div>
                <div style={{ fontWeight: '600' }}>
                  Record: {teamStats.get(visitorTeam)?.wins}-{teamStats.get(visitorTeam)?.losses}
                </div>
              </div>
            </div>

            {/* Recent Form */}
            <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: `1px solid ${colors.border}` }}>
              <div style={{ fontSize: '0.75rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
                Recent Form (Last 5 Games)
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
                {teamStats.get(homeTeam)?.recentGames.map((game: any, i: number) => (
                  <div
                    key={i}
                    style={{
                      width: '24px',
                      height: '24px',
                      borderRadius: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '0.7rem',
                      fontWeight: '700',
                      backgroundColor: game.result === 'W' ? colors.success : colors.danger,
                      color: 'white'
                    }}
                  >
                    {game.result}
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {teamStats.get(visitorTeam)?.recentGames.map((game: any, i: number) => (
                  <div
                    key={i}
                    style={{
                      width: '24px',
                      height: '24px',
                      borderRadius: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '0.7rem',
                      fontWeight: '700',
                      backgroundColor: game.result === 'W' ? colors.success : colors.danger,
                      color: 'white'
                    }}
                  >
                    {game.result}
                  </div>
                ))}
              </div>
            </div>

            {/* Matchup History */}
            {matchupHistory.length > 0 && (
              <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: `1px solid ${colors.border}` }}>
                <div style={{ fontSize: '0.75rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
                  Head-to-Head (Last 5 Meetings)
                </div>
                {matchupHistory.map((game, i) => (
                  <div
                    key={i}
                    style={{
                      fontSize: '0.7rem',
                      padding: '0.25rem 0',
                      display: 'flex',
                      justifyContent: 'space-between'
                    }}
                  >
                    <span>{new Date(game.date).toLocaleDateString()}</span>
                    <span style={{ fontWeight: '600' }}>
                      {game.home_team.abbreviation} {game.home_team_score} - {game.visitor_team_score} {game.visitor_team.abbreviation}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Game State Inputs */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1.5rem' }}>
          <div>
            <div style={styles.label}>QUARTER</div>
            <select
              style={styles.select}
              value={gameState.quarter}
              onChange={(e) => setGameState(prev => ({ ...prev, quarter: Number(e.target.value) }))}
            >
              <option value={1}>Q1</option>
              <option value={2}>Q2</option>
              <option value={3}>Q3</option>
              <option value={4}>Q4</option>
            </select>
          </div>
          <div>
            <div style={styles.label}>MINUTES IN Q</div>
            <input
              type="number"
              min="0"
              max="15"
              style={styles.input}
              value={gameState.minutesInQuarter}
              onChange={(e) => setGameState(prev => ({ ...prev, minutesInQuarter: Number(e.target.value) }))}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1.5rem' }}>
          <div>
            <div style={styles.label}>HOME SCORE</div>
            <input
              type="number"
              min="0"
              style={styles.input}
              value={gameState.homeScore}
              onChange={(e) => setGameState(prev => ({ ...prev, homeScore: Number(e.target.value) }))}
            />
          </div>
          <div>
            <div style={styles.label}>AWAY SCORE</div>
            <input
              type="number"
              min="0"
              style={styles.input}
              value={gameState.awayScore}
              onChange={(e) => setGameState(prev => ({ ...prev, awayScore: Number(e.target.value) }))}
            />
          </div>
        </div>

        <button
          style={styles.button}
          onClick={makePredictionNFL}
          disabled={!homeTeam || !visitorTeam}
          onMouseEnter={(e) => {
            if (homeTeam && visitorTeam) {
              e.currentTarget.style.transform = 'translateY(-2px)'
              e.currentTarget.style.boxShadow = `0 8px 16px rgba(239, 68, 68, 0.3)`
            }
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.transform = 'translateY(0)'
            e.currentTarget.style.boxShadow = 'none'
          }}
        >
          {loading ? 'Analyzing...' : 'Predict Final Score'}
        </button>

        {/* Prediction Display */}
        {prediction && !loading && (
          <div style={{
            marginTop: '2rem',
            padding: '2rem',
            backgroundColor: colors.cardBg,
            borderRadius: '1rem',
            border: `1px solid ${colors.border}`
          }}>
            <div style={{
              fontSize: '1.25rem',
              fontWeight: '700',
              marginBottom: '1.5rem',
              textAlign: 'center'
            }}>
              Predicted Final Score
            </div>

            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '1rem',
              padding: '1rem',
              backgroundColor: '#0f1419',
              borderRadius: '0.5rem'
            }}>
              <div style={{ fontSize: '1rem', fontWeight: '600' }}>
                {prediction.homeTeam}
              </div>
              <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.primary }}>
                {prediction.predictedFinalHomeScore}
              </div>
            </div>

            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: '1rem',
              padding: '1rem',
              backgroundColor: '#0f1419',
              borderRadius: '0.5rem'
            }}>
              <div style={{ fontSize: '1rem', fontWeight: '600' }}>
                {prediction.visitorTeam}
              </div>
              <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.primary }}>
                {prediction.predictedFinalAwayScore}
              </div>
            </div>

            <div style={{
              marginTop: '1.5rem',
              padding: '1.5rem',
              backgroundColor: '#0f1419',
              borderRadius: '0.5rem',
              textAlign: 'center'
            }}>
              <div style={{ fontSize: '0.875rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
                Predicted Total
              </div>
              <div style={{
                fontSize: '2rem',
                fontWeight: '700',
                background: `linear-gradient(135deg, ${colors.primary} 0%, ${colors.accent} 100%)`,
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                backgroundClip: 'text'
              }}>
                {prediction.predictedTotal}
              </div>
              <div style={{ marginTop: '1rem', fontSize: '0.875rem', color: colors.textMuted }}>
                Confidence: {(prediction.confidence * 100).toFixed(1)}%
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Right Panel - Charts and Stats */}
      <div>
        <div style={{
          fontSize: '1.75rem',
          fontWeight: '700',
          marginBottom: '2rem'
        }}>
          Live Score Trajectory Analysis
        </div>

        {/* Stats Grid */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: '1rem',
          marginBottom: '2rem'
        }}>
          <div style={{
            textAlign: 'center',
            padding: '1rem',
            backgroundColor: colors.cardBg,
            borderRadius: '0.75rem'
          }}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Season Average
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.primary }}>
              {statisticalAnalysis.mean.toFixed(1)}
            </div>
          </div>

          <div style={{
            textAlign: 'center',
            padding: '1rem',
            backgroundColor: colors.cardBg,
            borderRadius: '0.75rem'
          }}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Std Deviation
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.accent }}>
              {statisticalAnalysis.standardDeviation.toFixed(1)}
            </div>
          </div>

          <div style={{
            textAlign: 'center',
            padding: '1rem',
            backgroundColor: colors.cardBg,
            borderRadius: '0.75rem'
          }}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Current Pace
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.success }}>
              {(() => {
                const currentTotal = gameState.homeScore + gameState.awayScore
                const quarterProgress = (gameState.quarter - 1) + (gameState.minutesInQuarter / 15)
                const gameProgress = quarterProgress / 4
                const projectedTotal = gameProgress > 0 ? currentTotal / gameProgress : 0
                return projectedTotal.toFixed(1)
              })()}
            </div>
          </div>

          <div style={{
            textAlign: 'center',
            padding: '1rem',
            backgroundColor: colors.cardBg,
            borderRadius: '0.75rem'
          }}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Game Progress
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.warning }}>
              {(() => {
                const quarterProgress = (gameState.quarter - 1) + (gameState.minutesInQuarter / 15)
                const gameProgress = quarterProgress / 4
                return (gameProgress * 100).toFixed(0)
              })()}%
            </div>
          </div>
        </div>

        {/* Statistical Ranges */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '1rem',
          marginBottom: '2rem'
        }}>
          <div style={styles.card}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              68% of games (±1σ)
            </div>
            <div style={{ fontSize: '1.25rem', fontWeight: '700' }}>
              {statisticalAnalysis.oneStdRange[0].toFixed(0)} - {statisticalAnalysis.oneStdRange[1].toFixed(0)}
            </div>
          </div>

          <div style={styles.card}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              95% of games (±2σ)
            </div>
            <div style={{ fontSize: '1.25rem', fontWeight: '700' }}>
              {statisticalAnalysis.twoStdRange[0].toFixed(0)} - {statisticalAnalysis.twoStdRange[1].toFixed(0)}
            </div>
          </div>

          <div style={styles.card}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              99.7% of games (±3σ)
            </div>
            <div style={{ fontSize: '1.25rem', fontWeight: '700' }}>
              {statisticalAnalysis.threeStdRange[0].toFixed(0)} - {statisticalAnalysis.threeStdRange[1].toFixed(0)}
            </div>
          </div>
        </div>

        {/* Main Trajectory Chart */}
        <div style={styles.card}>
          <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem'}}>
            <h3 style={{fontSize: '1.25rem', fontWeight: '700', marginBottom: 0}}>
              📊 Live Score Trajectory Analysis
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
              viewBox={`${-panOffset.x / zoomLevel} ${-panOffset.y / zoomLevel} ${750 / zoomLevel} ${600 / zoomLevel}`}
              preserveAspectRatio="xMidYMid meet"
              onMouseMove={handleChartMouseMove}
              onMouseDown={handleChartMouseDown}
              onMouseUp={handleChartMouseUp}
              onMouseLeave={() => { setHoveredPoint(null); setIsDragging(false); setIsBoxSelecting(false) }}
              style={{cursor: isDragging ? 'grabbing' : isBoxSelecting ? 'crosshair' : 'default', userSelect: 'none'}}
            >
              <defs>
                <linearGradient id="sigma3GradNFL" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.05" />
                </linearGradient>
                <linearGradient id="sigma1GradNFL" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#5b8def" stopOpacity="0.3" />
                  <stop offset="100%" stopColor="#5b8def" stopOpacity="0.1" />
                </linearGradient>
                <filter id="glowNFL">
                  <feGaussianBlur stdDeviation="3" result="coloredBlur"/>
                  <feMerge>
                    <feMergeNode in="coloredBlur"/>
                    <feMergeNode in="SourceGraphic"/>
                  </feMerge>
                </filter>
              </defs>

              {/* 3σ region */}
              <path
                d={`M 60 ${540 - (chartData[0].threeStdLower / 80) * 480}
                    ${chartData.map((point, i) => `L ${60 + (i * 21)} ${540 - (point.threeStdLower / 80) * 480}`).join(' ')}
                    ${chartData.slice().reverse().map((point, i) => `L ${690 - (i * 21)} ${540 - (point.threeStdUpper / 80) * 480}`).join(' ')}
                    Z`}
                fill="url(#sigma3GradNFL)"
              />

              {/* 1σ region */}
              <path
                d={`M 60 ${540 - (chartData[0].oneStdLower / 80) * 480}
                    ${chartData.map((point, i) => `L ${60 + (i * 21)} ${540 - (point.oneStdLower / 80) * 480}`).join(' ')}
                    ${chartData.slice().reverse().map((point, i) => `L ${690 - (i * 21)} ${540 - (point.oneStdUpper / 80) * 480}`).join(' ')}
                    Z`}
                fill="url(#sigma1GradNFL)"
              />

              {/* Expected line */}
              <path
                d={`M 60 ${540 - (chartData[0].expected / 80) * 480} ${chartData.map((point, i) =>
                  `L ${60 + (i * 21)} ${540 - (point.expected / 80) * 480}`
                ).join(' ')}`}
                stroke="#5b8def"
                strokeWidth="3"
                fill="none"
                filter="url(#glowNFL)"
              />

              {/* Current game trajectory overlay */}
              {currentGameTrajectory.length > 0 && (
                <path
                  d={currentGameTrajectory.map((point, index) => {
                    const x = 60 + (point.minute * 10.5)
                    const y = 540 - (point.points / 80) * 480
                    return index === 0 ? `M ${x} ${y}` : `L ${x} ${y}`
                  }).join(' ')}
                  stroke="#ef4444"
                  strokeWidth="3"
                  fill="none"
                  opacity="0.85"
                  filter="url(#glowNFL)"
                />
              )}

              {/* Current marker */}
              {currentGameTrajectory.length > 0 && (() => {
                const currentPoint = currentGameTrajectory[currentGameTrajectory.length - 1]
                const x = 60 + (currentPoint.minute * 10.5)
                const y = 540 - (currentPoint.points / 80) * 480
                return (
                  <g>
                    <circle
                      cx={x}
                      cy={y}
                      r="8"
                      fill="#ef4444"
                      stroke="#fff"
                      strokeWidth="2"
                      filter="url(#glowNFL)"
                    />
                    <text
                      x={x}
                      y={y - 15}
                      textAnchor="middle"
                      fontSize="12"
                      fill="#ef4444"
                      fontWeight="bold"
                    >
                      {Math.round(currentPoint.points)}
                    </text>
                  </g>
                )
              })()}

              {/* Prediction line */}
              {prediction && currentGameTrajectory.length > 0 && (() => {
                const currentPoint = currentGameTrajectory[currentGameTrajectory.length - 1]
                const currentX = 60 + (currentPoint.minute * 10.5)
                const currentY = 540 - (currentPoint.points / 80) * 480
                const endX = 60 + (60 * 10.5) // End of game (60 minutes)
                const endY = 540 - (prediction.predictedTotal / 80) * 480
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
                      filter="url(#glowNFL)"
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
              {[80, 70, 60, 50, 40, 30, 20, 10].map((val) => (
                <line
                  key={val}
                  x1="60"
                  y1={540 - (val / 80) * 480}
                  x2="690"
                  y2={540 - (val / 80) * 480}
                  stroke={colors.border}
                  strokeWidth="1"
                  strokeDasharray="4,4"
                  opacity="0.3"
                />
              ))}

              {/* Y-axis */}
              {[80, 70, 60, 50, 40, 30, 20, 10, 0].map((val, i) => (
                <text key={val} x="45" y={60 + (i * 60)} fontSize="12" fill={colors.textMuted} textAnchor="end">{val}</text>
              ))}

              {/* X-axis */}
              {[0, 15, 30, 45, 60].map((val, i) => (
                <text key={val} x={60 + (i * 157.5)} y="575" fontSize="12" fill={colors.textMuted} textAnchor="middle">{val}</text>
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
                x="375"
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

          <div style={{display: 'flex', justifyContent: 'center', gap: '2rem', marginTop: '1.5rem', fontSize: '0.85rem', flexWrap: 'wrap'}}>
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
                <span>Current Game Progress</span>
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

        {/* Scoring Metrics */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: '1rem',
          marginTop: '2rem'
        }}>
          <div style={styles.card}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Current Total
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: '700' }}>
              {gameState.homeScore + gameState.awayScore}
            </div>
          </div>

          <div style={styles.card}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Expected at This Time
            </div>
            <div style={{ fontSize: '1.5rem', fontWeight: '700' }}>
              {(() => {
                const currentTime = (gameState.quarter - 1) * 15 + gameState.minutesInQuarter
                const gameProgress = currentTime / 60
                return (statisticalAnalysis.mean * gameProgress).toFixed(0)
              })()}
            </div>
          </div>

          <div style={styles.card}>
            <div style={{ fontSize: '0.7rem', color: colors.textMuted, marginBottom: '0.5rem' }}>
              Variance from Expected
            </div>
            <div style={{
              fontSize: '1.5rem',
              fontWeight: '700',
              color: (() => {
                const currentTime = (gameState.quarter - 1) * 15 + gameState.minutesInQuarter
                const gameProgress = currentTime / 60
                const expected = statisticalAnalysis.mean * gameProgress
                const current = gameState.homeScore + gameState.awayScore
                return current > expected ? colors.success : colors.danger
              })()
            }}>
              {(() => {
                const currentTime = (gameState.quarter - 1) * 15 + gameState.minutesInQuarter
                const gameProgress = currentTime / 60
                const expected = statisticalAnalysis.mean * gameProgress
                const current = gameState.homeScore + gameState.awayScore
                const variance = current - expected
                return (variance > 0 ? '+' : '') + variance.toFixed(0)
              })()}
            </div>
          </div>
        </div>

        {/* Points Per Minute Analysis */}
        <div style={{
          ...styles.card,
          marginTop: '2rem'
        }}>
          <h3 style={{
            fontSize: '1.25rem',
            fontWeight: '700',
            marginBottom: '0.5rem'
          }}>
            ⏱️ Points Per Minute Analysis
          </h3>
          <div style={{fontSize: '0.85rem', color: colors.textMuted, marginBottom: '1.5rem'}}>
            Average points scored per game minute with standard deviation ranges
          </div>
          <div style={{position: 'relative', height: '350px', overflowX: 'auto'}}>
            <svg width="100%" height="100%" viewBox="0 0 1300 350" preserveAspectRatio="xMidYMid meet">
              <defs>
                <linearGradient id="minuteStdDevGradNFL" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#5b8def" stopOpacity="0.3" />
                  <stop offset="100%" stopColor="#5b8def" stopOpacity="0.1" />
                </linearGradient>
                <linearGradient id="minute3StdDevGradNFL" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0.05" />
                </linearGradient>
              </defs>

              {/* Grid lines */}
              {[0, 0.5, 1.0, 1.5, 2.0, 2.5].map((val) => (
                <g key={val}>
                  <line
                    x1="60"
                    y1={300 - (val * 100)}
                    x2="1240"
                    y2={300 - (val * 100)}
                    stroke={colors.border}
                    strokeWidth="1"
                    strokeDasharray="4,4"
                  />
                  <text
                    x="45"
                    y={305 - (val * 100)}
                    fontSize="11"
                    fill={colors.textMuted}
                    textAnchor="end"
                  >
                    {val.toFixed(1)}
                  </text>
                </g>
              ))}

              {/* 3 Standard deviation area */}
              {pointsPerMinuteStats.length > 0 && (
                <path
                  d={`M 60 ${300 - Math.min((pointsPerMinuteStats[0]?.threeStdLowerBound || 0), 2.5) * 100}
                      ${pointsPerMinuteStats.map((stat, i) =>
                        `L ${60 + (i * 20)} ${300 - Math.min(stat.threeStdLowerBound, 2.5) * 100}`
                      ).join(' ')}
                      ${pointsPerMinuteStats.slice().reverse().map((stat, i) =>
                        `L ${1240 - (i * 20)} ${300 - Math.min(stat.threeStdUpperBound, 2.5) * 100}`
                      ).join(' ')}
                      Z`}
                  fill="url(#minute3StdDevGradNFL)"
                />
              )}

              {/* 1 Standard deviation area */}
              {pointsPerMinuteStats.length > 0 && (
                <path
                  d={`M 60 ${300 - Math.min((pointsPerMinuteStats[0]?.lowerBound || 0), 2.5) * 100}
                      ${pointsPerMinuteStats.map((stat, i) =>
                        `L ${60 + (i * 20)} ${300 - Math.min(stat.lowerBound, 2.5) * 100}`
                      ).join(' ')}
                      ${pointsPerMinuteStats.slice().reverse().map((stat, i) =>
                        `L ${1240 - (i * 20)} ${300 - Math.min(stat.upperBound, 2.5) * 100}`
                      ).join(' ')}
                      Z`}
                  fill="url(#minuteStdDevGradNFL)"
                />
              )}

              {/* Average line */}
              {pointsPerMinuteStats.length > 0 && (
                <path
                  d={`M 60 ${300 - Math.min((pointsPerMinuteStats[0]?.avgPoints || 0), 2.5) * 100}
                      ${pointsPerMinuteStats.map((stat, i) =>
                        `L ${60 + (i * 20)} ${300 - Math.min(stat.avgPoints, 2.5) * 100}`
                      ).join(' ')}`}
                  stroke="#5b8def"
                  strokeWidth="3"
                  fill="none"
                  filter="url(#glowNFL)"
                />
              )}

              {/* Current game PPM line */}
              {currentGameMinuteByMinute.length > 0 && (
                <path
                  d={`M 60 ${300 - Math.min((currentGameMinuteByMinute[0]?.points || 0), 2.5) * 100}
                      ${currentGameMinuteByMinute.map((minuteData, i) =>
                        `L ${60 + ((minuteData.minute - 1) * 20)} ${300 - Math.min(minuteData.points, 2.5) * 100}`
                      ).join(' ')}`}
                  stroke="#ef4444"
                  strokeWidth="3"
                  fill="none"
                  opacity="0.85"
                  filter="url(#glowNFL)"
                />
              )}

              {/* X-axis labels (every 10 minutes) */}
              {[0, 10, 20, 30, 40, 50, 60].map((minute) => (
                <g key={minute}>
                  <line
                    x1={60 + ((minute - 1) * 20)}
                    y1="300"
                    x2={60 + ((minute - 1) * 20)}
                    y2="305"
                    stroke={colors.textMuted}
                    strokeWidth="1"
                  />
                  <text
                    x={60 + ((minute - 1) * 20)}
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
                x="650"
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
  )
}
