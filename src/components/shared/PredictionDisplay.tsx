import React from 'react'
import type { PredictionResult } from '../../types/shared'

interface PredictionDisplayProps {
  prediction: PredictionResult | null
  loading: boolean
}

export const PredictionDisplay: React.FC<PredictionDisplayProps> = ({ prediction, loading }) => {
  if (loading) {
    return (
      <div style={{
        padding: '2rem',
        textAlign: 'center',
        color: '#9ca3af'
      }}>
        Analyzing game data...
      </div>
    )
  }

  if (!prediction) {
    return null
  }

  const styles = {
    container: {
      marginTop: '2rem',
      padding: '2rem',
      backgroundColor: '#1a1f2e',
      borderRadius: '1rem',
      border: '1px solid #1f2937'
    },
    header: {
      fontSize: '1.25rem',
      fontWeight: '700' as const,
      marginBottom: '1.5rem',
      color: '#f3f4f6',
      textAlign: 'center' as const
    },
    scoreRow: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: '1rem',
      padding: '1rem',
      backgroundColor: '#0f1419',
      borderRadius: '0.5rem'
    },
    teamName: {
      fontSize: '1rem',
      color: '#f3f4f6',
      fontWeight: '600' as const
    },
    score: {
      fontSize: '1.5rem',
      fontWeight: '700' as const,
      color: '#5b8def'
    },
    total: {
      marginTop: '1.5rem',
      padding: '1.5rem',
      backgroundColor: '#0f1419',
      borderRadius: '0.5rem',
      textAlign: 'center' as const
    },
    totalLabel: {
      fontSize: '0.875rem',
      color: '#9ca3af',
      marginBottom: '0.5rem'
    },
    totalValue: {
      fontSize: '2rem',
      fontWeight: '700' as const,
      background: 'linear-gradient(135deg, #5b8def 0%, #8b5cf6 100%)',
      WebkitBackgroundClip: 'text',
      WebkitTextFillColor: 'transparent',
      backgroundClip: 'text'
    },
    confidence: {
      marginTop: '1rem',
      fontSize: '0.875rem',
      color: '#9ca3af'
    }
  }

  return (
    <div style={styles.container}>
      <div style={styles.header}>Predicted Final Score</div>

      <div style={styles.scoreRow}>
        <div style={styles.teamName}>{prediction.homeTeam}</div>
        <div style={styles.score}>{prediction.predictedFinalHomeScore}</div>
      </div>

      <div style={styles.scoreRow}>
        <div style={styles.teamName}>{prediction.visitorTeam}</div>
        <div style={styles.score}>{prediction.predictedFinalAwayScore}</div>
      </div>

      <div style={styles.total}>
        <div style={styles.totalLabel}>Predicted Total</div>
        <div style={styles.totalValue}>{prediction.predictedTotal}</div>
        <div style={styles.confidence}>
          Confidence: {(prediction.confidence * 100).toFixed(1)}%
        </div>
      </div>
    </div>
  )
}
