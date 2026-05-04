# Play-by-Play Data Implementation

## 📋 Overview

This implementation fetches minute-by-minute scoring data for all NBA games from the past 3 seasons (2022-23, 2023-24, 2024-25) and stores it efficiently in localStorage.

---

## 🗂️ File Structure

```
src/
├── types/
│   └── playByPlay.ts                    # TypeScript type definitions
├── services/
│   ├── playByPlayStorage.ts             # localStorage cache management
│   └── playByPlayAggregator.ts          # Data fetching & aggregation
├── hooks/
│   └── usePlayByPlayData.ts             # React hook for accessing data
├── components/
│   ├── shared/
│   │   └── DataLoadingModal.tsx         # Progress UI during fetch
│   └── test/
│       └── PlayByPlayTest.tsx           # Test component
└── test-playbyplay.tsx                  # Test entry point

test-playbyplay.html                     # Test page (standalone)
```

---

## 🧪 How to Test

### Option 1: Using Test Page (Recommended)

1. **Start the dev server:**
   ```bash
   npm run dev
   ```

2. **Open the test page:**
   Navigate to: `http://localhost:5173/test-playbyplay.html`

3. **What happens:**
   - First load: Fetches ~3,200 games (3-5 minutes)
   - Shows progress modal with real-time updates
   - Saves to localStorage (~700-800 KB)
   - Displays summary and sample games

4. **Test features:**
   - Click "Refresh Data" to refetch everything
   - Click "Clear Cache" to reset and test fresh fetch
   - Reload page to verify data loads instantly from cache

### Option 2: Integrate into Main App

Temporarily modify `src/main.tsx`:

```typescript
// Change this line:
import App from './App.tsx'

// To this:
import { PlayByPlayTest } from './components/test/PlayByPlayTest'

// And change this:
<App />

// To this:
<PlayByPlayTest />
```

Then run `npm run dev` and visit `http://localhost:5173`

---

## 📦 Data Structure

### Storage Format

```typescript
{
  version: "1.0.0",
  lastUpdated: "2025-01-18T10:00:00Z",
  metadata: {
    totalGames: 3200,
    seasons: [
      { season: "2024-25", games: 600, startDate: "2024-10-22", ... },
      { season: "2023-24", games: 1300, startDate: "2023-10-24", ... },
      { season: "2022-23", games: 1300, startDate: "2022-10-18", ... }
    ]
  },
  games: {
    "401705091": {
      d: "2025-01-10",       // date
      s: "2024-25",          // season
      h: "IND",              // home team
      a: "GS",               // away team
      hs: 108,               // home score
      as: 96,                // away score
      m: [2,2,4,4,9,7,...]   // 48 minutes of scoring
    }
    // ... ~3,200 more games
  }
}
```

### Usage Example

```typescript
import { usePlayByPlayData } from './hooks/usePlayByPlayData'

function MyComponent() {
  const { data, loading, progress } = usePlayByPlayData()

  if (loading) return <div>Loading...</div>

  // Get a specific game
  const game = data.games["401705091"]
  console.log(game.m) // [2,2,4,4,9,7,...] - all 48 minutes

  // Calculate stats
  const totalGames = data.metadata.totalGames
  const season202425 = Object.values(data.games)
    .filter(g => g.s === "2024-25")
}
```

---

## ⚙️ Configuration

### Adjust Fetch Speed

In `src/services/playByPlayAggregator.ts`:

```typescript
const BATCH_SIZE = 50      // Games per batch (default: 50)
const BATCH_DELAY = 2000   // ms between batches (default: 2000)
const GAME_DELAY = 100     // ms between games (default: 100)
```

**Lower delays = faster but higher API load**
**Higher delays = slower but more API-friendly**

### Change Seasons

In `src/services/playByPlayAggregator.ts`, modify the `seasons` array:

```typescript
const seasons = [
  { year: 2024, name: '2024-25', startDate: '2024-10-22', endDate: '2025-04-13' },
  { year: 2023, name: '2023-24', startDate: '2023-10-24', endDate: '2024-04-14' },
  { year: 2022, name: '2022-23', startDate: '2022-10-18', endDate: '2023-04-09' }
]
```

---

## 📊 Expected Results

### Fetch Stats
- **Total Games:** ~3,200
- **Fetch Time:** 3-5 minutes (first load only)
- **Storage Size:** ~700-800 KB
- **Success Rate:** ~95-100%
- **Data Accuracy:** 90-100% of points per game

### Storage
- **localStorage Key:** `nba-playbyplay-data-v1`
- **Size Limit:** 5-10 MB (we use <1 MB)
- **Persistence:** Survives browser restarts

---

## 🐛 Troubleshooting

### Issue: "QuotaExceededError"
**Solution:** localStorage is full. The service will automatically clear old data and retry.

### Issue: Some games have 0 points
**Solution:** ESPN API doesn't have play-by-play for that game. This is expected for ~5-10% of games.

### Issue: Fetch is too slow
**Solution:** Reduce `BATCH_DELAY` and `GAME_DELAY` in `playByPlayAggregator.ts`

### Issue: Can't clear cache
**Solution:** Use browser DevTools > Application > localStorage > Delete

### Issue: Data not loading
**Solution:** Check browser console for errors. Clear cache with "Clear Cache" button.

---

## 🔄 Next Steps

After testing and confirming it works:

1. **Integrate into main app:**
   - Add `usePlayByPlayData()` hook to main Dashboard
   - Replace simulated baseline with real aggregated data
   - Remove sine wave calculations from `App.tsx`

2. **Add aggregation functions:**
   - Calculate mean/stddev per minute across all games
   - Use for confidence bands in charts

3. **Add UI elements:**
   - "Last updated" timestamp
   - "Refresh data" button in settings
   - Data source indicator

---

## 📝 Notes

- First load takes 3-5 minutes (one-time)
- Subsequent loads are instant (cached)
- Data auto-refreshes can be added later
- Individual game data preserved for future features
- Total storage: <1 MB (very efficient!)

---

## ✅ Testing Checklist

- [ ] Start dev server
- [ ] Open test page
- [ ] Verify fetch starts automatically
- [ ] Watch progress modal
- [ ] Verify completion message
- [ ] Check sample games displayed
- [ ] Click "Refresh Data" - should refetch
- [ ] Reload page - should load instantly
- [ ] Click "Clear Cache" - should clear
- [ ] Reload page - should fetch again

---

## 🚀 Ready to Test!

Run: `npm run dev` and open `http://localhost:5173/test-playbyplay.html`

The test page will guide you through the process with real-time feedback!
