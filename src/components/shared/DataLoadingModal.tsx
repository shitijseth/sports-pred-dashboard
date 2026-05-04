/**
 * Modal component to show progress while loading play-by-play data
 */

import React from 'react'
import type { FetchProgress } from '../../types/playByPlay'

interface DataLoadingModalProps {
  progress: FetchProgress
  onCancel?: () => void
}

export const DataLoadingModal: React.FC<DataLoadingModalProps> = ({ progress, onCancel }) => {
  const formatTime = (seconds: number): string => {
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${minutes}m ${secs}s`
  }

  const getStageLabel = (stage: FetchProgress['stage']): string => {
    switch (stage) {
      case 'initializing': return 'Initializing...'
      case 'fetching': return 'Fetching play-by-play data'
      case 'processing': return 'Processing data'
      case 'saving': return 'Saving to cache'
      case 'complete': return 'Complete!'
      case 'error': return 'Error'
      default: return 'Loading...'
    }
  }

  const colors = {
    bg: '#0a0e1a',
    cardBg: '#0f1419',
    border: '#1f2937',
    text: '#f3f4f6',
    textMuted: '#9ca3af',
    primary: '#5b8def',
    success: '#10b981',
    danger: '#ef4444',
  }

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(0, 0, 0, 0.85)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 9999,
      backdropFilter: 'blur(4px)'
    }}>
      <div style={{
        backgroundColor: colors.cardBg,
        borderRadius: '1.5rem',
        padding: '3rem',
        maxWidth: '500px',
        width: '90%',
        border: `1px solid ${colors.border}`,
        boxShadow: '0 20px 60px rgba(0, 0, 0, 0.5)'
      }}>
        {/* Icon */}
        <div style={{
          fontSize: '4rem',
          textAlign: 'center',
          marginBottom: '1.5rem',
          animation: progress.stage === 'fetching' ? 'spin 2s linear infinite' : 'none'
        }}>
          🏀
        </div>

        <style>
          {`
            @keyframes spin {
              from { transform: rotate(0deg); }
              to { transform: rotate(360deg); }
            }
          `}
        </style>

        {/* Title */}
        <h2 style={{
          fontSize: '1.5rem',
          fontWeight: '700',
          color: colors.text,
          textAlign: 'center',
          marginBottom: '0.5rem'
        }}>
          {getStageLabel(progress.stage)}
        </h2>

        {/* Message */}
        {progress.message && (
          <p style={{
            fontSize: '0.9rem',
            color: colors.textMuted,
            textAlign: 'center',
            marginBottom: '2rem'
          }}>
            {progress.message}
          </p>
        )}

        {/* Progress Bar */}
        {progress.total > 0 && (
          <>
            <div style={{
              width: '100%',
              height: '12px',
              backgroundColor: '#1a1f2e',
              borderRadius: '6px',
              overflow: 'hidden',
              marginBottom: '1rem',
              border: `1px solid ${colors.border}`
            }}>
              <div style={{
                width: `${progress.percent}%`,
                height: '100%',
                background: `linear-gradient(90deg, ${colors.primary}, ${colors.success})`,
                transition: 'width 0.3s ease',
                borderRadius: '6px'
              }} />
            </div>

            {/* Stats */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.85rem',
              color: colors.textMuted,
              marginBottom: '1.5rem'
            }}>
              <span>{progress.current} / {progress.total} games</span>
              <span>{progress.percent}%</span>
            </div>
          </>
        )}

        {/* Additional Info */}
        {progress.stage === 'fetching' && (
          <div style={{
            backgroundColor: '#1a1f2e',
            borderRadius: '0.75rem',
            padding: '1rem',
            marginBottom: '1.5rem',
            border: `1px solid ${colors.border}`
          }}>
            <div style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '1rem',
              fontSize: '0.85rem'
            }}>
              {progress.currentSeason && (
                <div>
                  <div style={{ color: colors.textMuted, marginBottom: '0.25rem' }}>Current Season</div>
                  <div style={{ color: colors.primary, fontWeight: '600' }}>{progress.currentSeason}</div>
                </div>
              )}
              {progress.estimatedTimeRemaining > 0 && (
                <div>
                  <div style={{ color: colors.textMuted, marginBottom: '0.25rem' }}>Time Remaining</div>
                  <div style={{ color: colors.success, fontWeight: '600' }}>{formatTime(progress.estimatedTimeRemaining)}</div>
                </div>
              )}
              {progress.failedGames > 0 && (
                <div>
                  <div style={{ color: colors.textMuted, marginBottom: '0.25rem' }}>Failed Games</div>
                  <div style={{ color: colors.danger, fontWeight: '600' }}>{progress.failedGames}</div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Error Message */}
        {progress.stage === 'error' && (
          <div style={{
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            border: `1px solid ${colors.danger}`,
            borderRadius: '0.75rem',
            padding: '1rem',
            marginBottom: '1.5rem',
            color: colors.danger,
            fontSize: '0.9rem'
          }}>
            {progress.message || 'An error occurred while loading data'}
          </div>
        )}

        {/* Success Message */}
        {progress.stage === 'complete' && (
          <div style={{
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            border: `1px solid ${colors.success}`,
            borderRadius: '0.75rem',
            padding: '1rem',
            marginBottom: '1.5rem',
            color: colors.success,
            fontSize: '0.9rem',
            textAlign: 'center'
          }}>
            ✅ Successfully loaded {progress.current} games!
          </div>
        )}

        {/* Cancel Button */}
        {onCancel && progress.stage !== 'complete' && progress.stage !== 'error' && (
          <button
            onClick={onCancel}
            style={{
              width: '100%',
              padding: '1rem',
              backgroundColor: 'transparent',
              border: `1px solid ${colors.border}`,
              borderRadius: '0.75rem',
              color: colors.text,
              fontSize: '0.9rem',
              fontWeight: '600',
              cursor: 'pointer',
              transition: 'all 0.2s'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = colors.danger
              e.currentTarget.style.color = colors.danger
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = colors.border
              e.currentTarget.style.color = colors.text
            }}
          >
            Cancel
          </button>
        )}

        {/* Note */}
        {progress.stage === 'fetching' && (
          <p style={{
            fontSize: '0.75rem',
            color: colors.textMuted,
            textAlign: 'center',
            marginTop: '1rem',
            fontStyle: 'italic'
          }}>
            This is a one-time load. Future visits will be instant.
          </p>
        )}
      </div>
    </div>
  )
}
