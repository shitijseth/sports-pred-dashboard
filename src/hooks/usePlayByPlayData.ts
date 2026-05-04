/**
 * React hook for accessing play-by-play data
 */

import { useState, useEffect } from 'react'
import type { PlayByPlayData, FetchProgress } from '../types/playByPlay'
import { PlayByPlayAggregator } from '../services/playByPlayAggregator'
import { PlayByPlayStorage } from '../services/playByPlayStorage'

export function usePlayByPlayData() {
  const [data, setData] = useState<PlayByPlayData | null>(null)
  const [loading, setLoading] = useState(true)
  const [progress, setProgress] = useState<FetchProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    loadData()
  }, [])

  const loadData = async () => {
    try {
      setLoading(true)
      setError(null)

      const playByPlayData = await PlayByPlayAggregator.getOrFetch((progress) => {
        setProgress(progress)
      })

      if (playByPlayData) {
        setData(playByPlayData)
      } else {
        setError('Failed to load play-by-play data')
      }
    } catch (err) {
      console.error('Error loading play-by-play data:', err)
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }

  const refresh = async () => {
    PlayByPlayStorage.clear()
    await loadData()
  }

  const abort = () => {
    PlayByPlayAggregator.abort()
    setLoading(false)
  }

  return {
    data,
    loading,
    progress,
    error,
    refresh,
    abort
  }
}
