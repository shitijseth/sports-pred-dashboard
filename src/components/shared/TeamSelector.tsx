import React from 'react'
import type { BaseTeam } from '../../types/shared'

interface TeamSelectorProps {
  teams: BaseTeam[]
  value: number | null
  onChange: (teamId: number | null) => void
  label: string
  placeholder?: string
}

export const TeamSelector: React.FC<TeamSelectorProps> = ({
  teams,
  value,
  onChange,
  label,
  placeholder = 'Select team'
}) => {
  const styles = {
    label: {
      fontSize: '0.75rem',
      fontWeight: '700' as const,
      textTransform: 'uppercase' as const,
      letterSpacing: '1px',
      marginBottom: '0.75rem',
      color: '#f3f4f6'
    },
    select: {
      width: '100%',
      padding: '1rem',
      backgroundColor: '#1a1f2e',
      border: '1px solid #1f2937',
      borderRadius: '0.75rem',
      color: '#f3f4f6',
      fontSize: '0.95rem',
      marginBottom: '1.5rem',
      cursor: 'pointer',
      outline: 'none'
    }
  }

  return (
    <div>
      <div style={styles.label}>{label}</div>
      <select
        style={styles.select}
        value={value || ''}
        onChange={(e) => onChange(Number(e.target.value) || null)}
      >
        <option value="">{placeholder}</option>
        {teams.map(team => (
          <option key={team.id} value={team.id}>
            {team.city} {team.name} ({team.abbreviation})
          </option>
        ))}
      </select>
    </div>
  )
}
