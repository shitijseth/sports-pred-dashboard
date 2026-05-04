/**
 * Test entry point for play-by-play data fetching
 *
 * To use: Temporarily change main.tsx to import this instead of App
 * Or create a separate test HTML file
 */

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { PlayByPlayTest } from './components/test/PlayByPlayTest'
import { ErrorBoundary } from './components/ErrorBoundary'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <PlayByPlayTest />
    </ErrorBoundary>
  </StrictMode>,
)
