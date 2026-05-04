import React from 'react'

interface Tab {
  id: string
  label: string
  icon: string
}

interface TabNavigationProps {
  tabs: Tab[]
  activeTab: string
  onTabChange: (tabId: string) => void
}

export const TabNavigation: React.FC<TabNavigationProps> = ({
  tabs,
  activeTab,
  onTabChange
}) => {
  const styles = {
    container: {
      display: 'flex',
      gap: '1rem',
      borderBottom: '2px solid #1f2937',
      marginBottom: '2rem'
    },
    button: (isActive: boolean) => ({
      padding: '1rem 2rem',
      fontSize: '1.1rem',
      fontWeight: '700' as const,
      background: isActive
        ? 'linear-gradient(135deg, #5b8def 0%, #8b5cf6 100%)'
        : 'transparent',
      color: isActive ? 'white' : '#9ca3af',
      border: 'none',
      borderRadius: '0.75rem 0.75rem 0 0',
      cursor: 'pointer',
      transition: 'all 0.3s',
      outline: 'none'
    })
  }

  return (
    <div style={styles.container}>
      {tabs.map(tab => (
        <button
          key={tab.id}
          onClick={() => onTabChange(tab.id)}
          style={styles.button(activeTab === tab.id)}
          onMouseEnter={(e) => {
            if (activeTab !== tab.id) {
              e.currentTarget.style.color = '#d1d5db'
            }
          }}
          onMouseLeave={(e) => {
            if (activeTab !== tab.id) {
              e.currentTarget.style.color = '#9ca3af'
            }
          }}
        >
          <span>{tab.icon}</span> {tab.label}
        </button>
      ))}
    </div>
  )
}
