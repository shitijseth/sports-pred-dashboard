/**
 * Storage manager for play-by-play data
 * Supports both localStorage (legacy) and file-based storage
 */

import type { PlayByPlayData } from '../types/playByPlay'

const STORAGE_KEY = 'nba-playbyplay-data-v1'
const CURRENT_VERSION = '1.0.0'
const DATA_FILE_PATH = '/data/playbyplay.json'

export class PlayByPlayStorage {
  private static fileData: PlayByPlayData | null = null
  private static fileLoadAttempted = false

  /**
   * Load play-by-play data from file (primary) or localStorage (fallback)
   */
  static async loadFromFile(): Promise<PlayByPlayData | null> {
    // Return cached file data if already loaded
    if (this.fileData) {
      return this.fileData
    }

    // Only attempt file load once
    if (this.fileLoadAttempted) {
      return null
    }
    this.fileLoadAttempted = true

    try {
      console.log('📂 Loading play-by-play data from file...')
      const response = await fetch(DATA_FILE_PATH)

      if (!response.ok) {
        console.log('ℹ️ No data file found, will use localStorage fallback')
        return null
      }

      const data: PlayByPlayData = await response.json()

      // Validate version
      if (data.version !== CURRENT_VERSION) {
        console.warn(`⚠️ Version mismatch: expected ${CURRENT_VERSION}, got ${data.version}`)
        return null
      }

      // Validate structure
      if (!data.games || !data.metadata) {
        console.warn('⚠️ Invalid data structure in file')
        return null
      }

      console.log(`✅ Loaded ${data.metadata.totalGames} games from file`)
      this.fileData = data
      return data
    } catch (error) {
      console.log('ℹ️ Could not load from file:', error)
      return null
    }
  }

  /**
   * Save play-by-play data to localStorage (for browser-based updates)
   */
  static save(data: PlayByPlayData): boolean {
    try {
      const jsonString = JSON.stringify(data)
      const sizeKB = (jsonString.length / 1024).toFixed(2)

      console.log(`💾 Saving play-by-play data to localStorage: ${sizeKB} KB`)

      localStorage.setItem(STORAGE_KEY, jsonString)

      console.log('✅ Data saved successfully')
      return true
    } catch (error) {
      console.error('❌ Error saving play-by-play data:', error)

      // Handle quota exceeded error
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        console.error('localStorage quota exceeded. Clearing old data...')
        this.clear()
      }

      return false
    }
  }

  /**
   * Load play-by-play data from localStorage (legacy/fallback)
   */
  static load(): PlayByPlayData | null {
    try {
      const jsonString = localStorage.getItem(STORAGE_KEY)

      if (!jsonString) {
        console.log('ℹ️ No cached play-by-play data found in localStorage')
        return null
      }

      const data: PlayByPlayData = JSON.parse(jsonString)

      // Validate version
      if (data.version !== CURRENT_VERSION) {
        console.warn(`⚠️ Version mismatch: expected ${CURRENT_VERSION}, got ${data.version}. Clearing cache.`)
        this.clear()
        return null
      }

      // Validate structure
      if (!data.games || !data.metadata) {
        console.warn('⚠️ Invalid data structure. Clearing cache.')
        this.clear()
        return null
      }

      const sizeKB = (jsonString.length / 1024).toFixed(2)
      console.log(`✅ Loaded play-by-play data from localStorage: ${data.metadata.totalGames} games, ${sizeKB} KB`)

      return data
    } catch (error) {
      console.error('❌ Error loading play-by-play data:', error)
      this.clear()
      return null
    }
  }

  /**
   * Check if cached data exists and is valid
   */
  static exists(): boolean {
    const data = this.load()
    return data !== null
  }

  /**
   * Clear cached data from localStorage
   */
  static clear(): void {
    try {
      localStorage.removeItem(STORAGE_KEY)
      console.log('🗑️ Cleared play-by-play cache')
    } catch (error) {
      console.error('❌ Error clearing cache:', error)
    }
  }

  /**
   * Get cache metadata without loading full data
   */
  static getMetadata(): { totalGames: number; lastUpdated: string; seasons: string[] } | null {
    // Check file data first
    if (this.fileData) {
      return {
        totalGames: this.fileData.metadata.totalGames,
        lastUpdated: this.fileData.lastUpdated,
        seasons: this.fileData.metadata.seasons.map(s => s.season)
      }
    }

    // Fall back to localStorage
    try {
      const jsonString = localStorage.getItem(STORAGE_KEY)
      if (!jsonString) return null

      const data: PlayByPlayData = JSON.parse(jsonString)

      return {
        totalGames: data.metadata.totalGames,
        lastUpdated: data.lastUpdated,
        seasons: data.metadata.seasons.map(s => s.season)
      }
    } catch {
      return null
    }
  }

  /**
   * Get storage size in KB
   */
  static getStorageSize(): number {
    try {
      const jsonString = localStorage.getItem(STORAGE_KEY)
      if (!jsonString) return 0

      return jsonString.length / 1024
    } catch {
      return 0
    }
  }

  /**
   * Generate a download of the data as a JSON file
   */
  static downloadAsFile(data: PlayByPlayData): void {
    const jsonString = JSON.stringify(data, null, 2)
    const blob = new Blob([jsonString], { type: 'application/json' })
    const url = URL.createObjectURL(blob)

    const a = document.createElement('a')
    a.href = url
    a.download = 'playbyplay.json'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)

    console.log('📥 Downloaded playbyplay.json')
  }
}
