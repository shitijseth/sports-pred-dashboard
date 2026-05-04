import React, { type ReactNode } from 'react'

interface DashboardLayoutProps {
  leftPanel: ReactNode
  rightPanel: ReactNode
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({ leftPanel, rightPanel }) => {
  const styles = {
    container: {
      display: 'grid',
      gridTemplateColumns: '400px 1fr',
      gap: '2rem',
      alignItems: 'start'
    },
    leftPanel: {
      position: 'sticky' as const,
      top: '2rem'
    },
    rightPanel: {
      minHeight: '100vh'
    }
  }

  return (
    <div style={styles.container}>
      <div style={styles.leftPanel}>{leftPanel}</div>
      <div style={styles.rightPanel}>{rightPanel}</div>
    </div>
  )
}
