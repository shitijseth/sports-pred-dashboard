/**
 * Test component for play-by-play data fetching
 * This is a temporary component to test the data fetching before full integration
 */

import React from 'react'
import { usePlayByPlayData } from '../../hooks/usePlayByPlayData'
import { DataLoadingModal } from '../shared/DataLoadingModal'
import { PlayByPlayStorage } from '../../services/playByPlayStorage'

export const PlayByPlayTest: React.FC = () => {
  const { data, loading, progress, error, refresh, abort } = usePlayByPlayData()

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

  const cacheMetadata = PlayByPlayStorage.getMetadata()
  const storageSize = PlayByPlayStorage.getStorageSize()

  return (
    <div style={{
      minHeight: '100vh',
      backgroundColor: colors.bg,
      color: colors.text,
      padding: '2rem'
    }}>
      {/* Loading Modal */}
      {loading && progress && (
        <DataLoadingModal progress={progress} onCancel={abort} />
      )}

      <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
        <h1 style={{
          fontSize: '2.5rem',
          fontWeight: '800',
          marginBottom: '2rem',
          textAlign: 'center'
        }}>
          Play-by-Play Data Test
        </h1>

        {/* Cache Info */}
        {cacheMetadata && (
          <div style={{
            backgroundColor: colors.cardBg,
            borderRadius: '1rem',
            padding: '2rem',
            marginBottom: '2rem',
            border: `1px solid ${colors.border}`
          }}>
            <h2 style={{ fontSize: '1.25rem', fontWeight: '700', marginBottom: '1rem' }}>
              📦 Cache Info
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem' }}>
              <div>
                <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>Total Games</div>
                <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.primary }}>{cacheMetadata.totalGames}</div>
              </div>
              <div>
                <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>Storage Size</div>
                <div style={{ fontSize: '1.5rem', fontWeight: '700', color: colors.success }}>{storageSize.toFixed(2)} KB</div>
              </div>
              <div>
                <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>Last Updated</div>
                <div style={{ fontSize: '0.9rem', fontWeight: '600', color: colors.text }}>
                  {new Date(cacheMetadata.lastUpdated).toLocaleString()}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>Seasons</div>
                <div style={{ fontSize: '0.9rem', fontWeight: '600', color: colors.text }}>
                  {cacheMetadata.seasons.join(', ')}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Error Display */}
        {error && (
          <div style={{
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            border: `2px solid ${colors.danger}`,
            borderRadius: '1rem',
            padding: '1.5rem',
            marginBottom: '2rem',
            color: colors.danger
          }}>
            <strong>Error:</strong> {error}
          </div>
        )}

        {/* Data Display */}
        {data && (
          <>
            {/* Summary Stats */}
            <div style={{
              backgroundColor: colors.cardBg,
              borderRadius: '1rem',
              padding: '2rem',
              marginBottom: '2rem',
              border: `1px solid ${colors.border}`
            }}>
              <h2 style={{ fontSize: '1.25rem', fontWeight: '700', marginBottom: '1.5rem' }}>
                📊 Data Summary
              </h2>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem' }}>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '2.5rem', fontWeight: '800', color: colors.primary }}>
                    {data.metadata.totalGames}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>Total Games</div>
                </div>
                {data.metadata.seasons.map(season => (
                  <div key={season.season} style={{ textAlign: 'center' }}>
                    <div style={{ fontSize: '2rem', fontWeight: '700', color: colors.success }}>
                      {season.games}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>{season.season}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Sample Games */}
            <div style={{
              backgroundColor: colors.cardBg,
              borderRadius: '1rem',
              padding: '2rem',
              marginBottom: '2rem',
              border: `1px solid ${colors.border}`
            }}>
              <h2 style={{ fontSize: '1.25rem', fontWeight: '700', marginBottom: '1.5rem' }}>
                🏀 Sample Games (First 5)
              </h2>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {Object.entries(data.games).slice(0, 5).map(([gameId, game]) => (
                  <div
                    key={gameId}
                    style={{
                      backgroundColor: '#1a1f2e',
                      borderRadius: '0.75rem',
                      padding: '1rem',
                      border: `1px solid ${colors.border}`
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.5rem' }}>
                      <span style={{ fontWeight: '700' }}>
                        {game.a} @ {game.h}
                      </span>
                      <span style={{ fontSize: '0.85rem', color: colors.textMuted }}>
                        {game.d} • {game.s}
                      </span>
                    </div>
                    <div style={{ fontSize: '1.25rem', fontWeight: '700', marginBottom: '0.5rem' }}>
                      {game.as} - {game.hs}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: colors.textMuted }}>
                      Minute-by-minute: {game.m.slice(0, 12).join(', ')}...
                    </div>
                    <div style={{ fontSize: '0.75rem', color: colors.textMuted, marginTop: '0.25rem' }}>
                      Total points in data: {game.m.reduce((sum, p) => sum + p, 0)} (Expected: {game.as + game.hs})
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* Actions */}
        <div style={{ display: 'flex', gap: '1rem', justifyContent: 'center' }}>
          <button
            onClick={refresh}
            disabled={loading}
            style={{
              padding: '1rem 2rem',
              background: 'linear-gradient(135deg, #5b8def 0%, #8b5cf6 100%)',
              border: 'none',
              borderRadius: '0.75rem',
              color: 'white',
              fontSize: '1rem',
              fontWeight: '700',
              cursor: loading ? 'not-allowed' : 'pointer',
              opacity: loading ? 0.5 : 1
            }}
          >
            🔄 Refresh Data
          </button>

          <button
            onClick={() => {
              PlayByPlayStorage.clear()
              window.location.reload()
            }}
            style={{
              padding: '1rem 2rem',
              backgroundColor: 'transparent',
              border: `2px solid ${colors.danger}`,
              borderRadius: '0.75rem',
              color: colors.danger,
              fontSize: '1rem',
              fontWeight: '700',
              cursor: 'pointer'
            }}
          >
            🗑️ Clear Cache
          </button>
        </div>

        {/* Instructions */}
        <div style={{
          backgroundColor: colors.cardBg,
          borderRadius: '1rem',
          padding: '2rem',
          marginTop: '2rem',
          border: `1px solid ${colors.border}`
        }}>
          <h2 style={{ fontSize: '1.25rem', fontWeight: '700', marginBottom: '1rem' }}>
            📝 Testing Instructions
          </h2>
          <ol style={{ fontSize: '0.9rem', lineHeight: '1.6', color: colors.textMuted }}>
            <li>First load will fetch all play-by-play data (~3-5 minutes)</li>
            <li>Progress will be shown in the modal</li>
            <li>Data is saved to localStorage for future visits</li>
            <li>Subsequent loads will be instant</li>
            <li>Click "Clear Cache" to test fresh fetch again</li>
          </ol>
        </div>
      </div>
    </div>
  )
}
