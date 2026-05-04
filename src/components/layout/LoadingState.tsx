import React from 'react'

interface LoadingStateProps {
  message?: string
}

export const LoadingState: React.FC<LoadingStateProps> = ({
  message = 'Loading data...'
}) => {
  const styles = {
    container: {
      display: 'flex',
      flexDirection: 'column' as const,
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: '60vh',
      gap: '1.5rem'
    },
    spinner: {
      width: '50px',
      height: '50px',
      border: '4px solid #1f2937',
      borderTop: '4px solid #5b8def',
      borderRadius: '50%',
      animation: 'spin 1s linear infinite'
    },
    message: {
      fontSize: '1.1rem',
      color: '#9ca3af',
      textAlign: 'center' as const
    }
  }

  return (
    <>
      <style>
        {`
          @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        `}
      </style>
      <div style={styles.container}>
        <div style={styles.spinner}></div>
        <div style={styles.message}>{message}</div>
      </div>
    </>
  )
}
