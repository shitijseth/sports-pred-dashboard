import type { Team } from '../types/nfl'

export const NFL_TEAMS: Team[] = [
  // AFC East
  { id: 1, name: "Bills", city: "Buffalo", abbreviation: "BUF", conference: "AFC", division: "East" },
  { id: 2, name: "Dolphins", city: "Miami", abbreviation: "MIA", conference: "AFC", division: "East" },
  { id: 3, name: "Patriots", city: "New England", abbreviation: "NE", conference: "AFC", division: "East" },
  { id: 4, name: "Jets", city: "New York", abbreviation: "NYJ", conference: "AFC", division: "East" },

  // AFC North
  { id: 5, name: "Ravens", city: "Baltimore", abbreviation: "BAL", conference: "AFC", division: "North" },
  { id: 6, name: "Bengals", city: "Cincinnati", abbreviation: "CIN", conference: "AFC", division: "North" },
  { id: 7, name: "Browns", city: "Cleveland", abbreviation: "CLE", conference: "AFC", division: "North" },
  { id: 8, name: "Steelers", city: "Pittsburgh", abbreviation: "PIT", conference: "AFC", division: "North" },

  // AFC South
  { id: 9, name: "Texans", city: "Houston", abbreviation: "HOU", conference: "AFC", division: "South" },
  { id: 10, name: "Colts", city: "Indianapolis", abbreviation: "IND", conference: "AFC", division: "South" },
  { id: 11, name: "Jaguars", city: "Jacksonville", abbreviation: "JAX", conference: "AFC", division: "South" },
  { id: 12, name: "Titans", city: "Tennessee", abbreviation: "TEN", conference: "AFC", division: "South" },

  // AFC West
  { id: 13, name: "Broncos", city: "Denver", abbreviation: "DEN", conference: "AFC", division: "West" },
  { id: 14, name: "Chiefs", city: "Kansas City", abbreviation: "KC", conference: "AFC", division: "West" },
  { id: 15, name: "Raiders", city: "Las Vegas", abbreviation: "LV", conference: "AFC", division: "West" },
  { id: 16, name: "Chargers", city: "Los Angeles", abbreviation: "LAC", conference: "AFC", division: "West" },

  // NFC East
  { id: 17, name: "Cowboys", city: "Dallas", abbreviation: "DAL", conference: "NFC", division: "East" },
  { id: 18, name: "Giants", city: "New York", abbreviation: "NYG", conference: "NFC", division: "East" },
  { id: 19, name: "Eagles", city: "Philadelphia", abbreviation: "PHI", conference: "NFC", division: "East" },
  { id: 20, name: "Commanders", city: "Washington", abbreviation: "WSH", conference: "NFC", division: "East" },

  // NFC North
  { id: 21, name: "Bears", city: "Chicago", abbreviation: "CHI", conference: "NFC", division: "North" },
  { id: 22, name: "Lions", city: "Detroit", abbreviation: "DET", conference: "NFC", division: "North" },
  { id: 23, name: "Packers", city: "Green Bay", abbreviation: "GB", conference: "NFC", division: "North" },
  { id: 24, name: "Vikings", city: "Minnesota", abbreviation: "MIN", conference: "NFC", division: "North" },

  // NFC South
  { id: 25, name: "Falcons", city: "Atlanta", abbreviation: "ATL", conference: "NFC", division: "South" },
  { id: 26, name: "Panthers", city: "Carolina", abbreviation: "CAR", conference: "NFC", division: "South" },
  { id: 27, name: "Saints", city: "New Orleans", abbreviation: "NO", conference: "NFC", division: "South" },
  { id: 28, name: "Buccaneers", city: "Tampa Bay", abbreviation: "TB", conference: "NFC", division: "South" },

  // NFC West
  { id: 29, name: "Cardinals", city: "Arizona", abbreviation: "ARI", conference: "NFC", division: "West" },
  { id: 30, name: "Rams", city: "Los Angeles", abbreviation: "LAR", conference: "NFC", division: "West" },
  { id: 31, name: "49ers", city: "San Francisco", abbreviation: "SF", conference: "NFC", division: "West" },
  { id: 32, name: "Seahawks", city: "Seattle", abbreviation: "SEA", conference: "NFC", division: "West" }
]
