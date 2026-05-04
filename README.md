# NBA Dashboard

An interactive NBA data analytics dashboard that pulls 100% real NBA game data from ESPN's API to visualize and statistically analyze game statistics. The dashboard predicts final game scores based on live game position using statistical analysis from actual historical season data.

## Features

- **100% Real NBA Data**: Fetches actual game results from 2024-25 and 2025-26 seasons via ESPN API - no mock data, no API key required!
- **Live Game Tracking**: See today's live NBA games with real-time scores that auto-refresh every 30 seconds
- **One-Click Load**: Click any live game to instantly load its data into the predictor
- **Score Prediction**: Predicts final game scores based on current quarter, time, and score using real historical patterns
- **Statistical Analysis**: Displays season averages, standard deviations, and confidence intervals (1σ, 2σ, 3σ) from real games
- **Interactive Visualization**: SVG-based charts with gradient-filled sigma regions and hover tooltips
- **Dark Modern UI**: Clean, professional dark theme interface
- **All 30 NBA Teams**: Complete team roster with real NBA data
- **Team Stats & Matchups**: Real historical data showing team performance and head-to-head records

## Setup

1. Install dependencies:
```bash
npm install
```

2. Start the development server:
```bash
npm run dev
```

3. Open your browser to `http://localhost:5173`

That's it! No API keys needed - completely free!

## How It Works

1. **Live Games**: If there are games today, they'll appear at the top with live scores
2. **Quick Load**: Click any live game to automatically populate the predictor with current data
3. **Manual Entry**: Or select teams manually and enter game state (quarter, time, scores)
4. **Get Predictions**: The system analyzes real historical data from 2024-25 season to predict the final score
5. **View Analysis**: See statistical confidence intervals based on actual games and how the current game compares to season averages

## Live Game Features

- **Auto-Refresh**: Scores update automatically every 30 seconds
- **Live Indicator**: Red pulsing dot shows which games are currently in progress
- **Game Status**: Shows quarter, time, and whether game is live, not started, or final
- **Instant Load**: Click any live or upcoming game to load it into the predictor

## Tech Stack

- React 18 + TypeScript + Vite
- Official NBA.com Stats API (stats.nba.com)
- Axios for API calls
- Native SVG for data visualization
- Inline React styles for modern dark theme

## Data Source

This dashboard uses ESPN's NBA API (site.api.espn.com) to fetch 100% real game data. All data is:
- **Real and Accurate**: Actual game results from the 2024-25 and 2025-26 NBA seasons
- **Free and Publicly Available**: No API keys or authentication required
- **Live Updates**: Today's games refresh every 30 seconds with real scores
- **Historical Data**: Fetches complete season history from ESPN's database
- **No Mock Data**: Every statistic, score, and prediction is based on real NBA games
