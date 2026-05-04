import type { StatisticalData } from '../types/shared'

export function calculateStatistics(totalPoints: number[]): StatisticalData {
  if (totalPoints.length === 0) {
    return {
      mean: 0,
      standardDeviation: 0,
      oneStdRange: [0, 0],
      twoStdRange: [0, 0],
      threeStdRange: [0, 0]
    }
  }

  const mean = totalPoints.reduce((a, b) => a + b, 0) / totalPoints.length
  const variance = totalPoints.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / totalPoints.length
  const stdDev = Math.sqrt(variance)

  return {
    mean,
    standardDeviation: stdDev,
    oneStdRange: [mean - stdDev, mean + stdDev],
    twoStdRange: [mean - 2 * stdDev, mean + 2 * stdDev],
    threeStdRange: [mean - 3 * stdDev, mean + 3 * stdDev]
  }
}

export function calculateMean(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((a, b) => a + b, 0) / values.length
}

export function calculateStandardDeviation(values: number[]): number {
  if (values.length === 0) return 0
  const mean = calculateMean(values)
  const variance = values.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / values.length
  return Math.sqrt(variance)
}
