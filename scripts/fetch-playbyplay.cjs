/**
 * Node.js script to fetch play-by-play data and save to disk
 * Run with: node scripts/fetch-playbyplay.cjs
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const OUTPUT_FILE = path.join(__dirname, '..', 'public', 'data', 'playbyplay.json');

// ESPN API endpoints
const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';

// Seasons to fetch
const SEASONS = [
  { year: 2024, name: '2024-25', startDate: '2024-10-22', endDate: '2025-04-13' },
  { year: 2023, name: '2023-24', startDate: '2023-10-24', endDate: '2024-04-14' },
  { year: 2022, name: '2022-23', startDate: '2022-10-18', endDate: '2023-04-09' }
];

// Helper to make HTTPS requests
function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error(`Failed to parse JSON from ${url}`));
        }
      });
    }).on('error', reject);
  });
}

// Sleep helper
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// Get games for a date range
async function getGamesForSeason(season) {
  const games = [];
  const start = new Date(season.startDate);
  const end = new Date(season.endDate);

  // Fetch scoreboard for each date
  let current = new Date(start);
  while (current <= end) {
    const dateStr = current.toISOString().split('T')[0].replace(/-/g, '');

    try {
      const url = `${ESPN_BASE}/scoreboard?dates=${dateStr}`;
      const data = await fetchJSON(url);

      if (data.events && data.events.length > 0) {
        for (const event of data.events) {
          const competition = event.competitions?.[0];
          if (!competition) continue;

          const homeTeam = competition.competitors?.find(c => c.homeAway === 'home');
          const awayTeam = competition.competitors?.find(c => c.homeAway === 'away');

          if (homeTeam && awayTeam && parseInt(homeTeam.score) > 0) {
            games.push({
              id: event.id,
              date: current.toISOString().split('T')[0],
              season: season.name,
              homeTeam: homeTeam.team?.abbreviation || 'UNK',
              awayTeam: awayTeam.team?.abbreviation || 'UNK',
              homeScore: parseInt(homeTeam.score) || 0,
              awayScore: parseInt(awayTeam.score) || 0,
              status: event.status?.type?.completed ? 'final' : 'other'
            });
          }
        }
        process.stdout.write(`\r${season.name}: ${dateStr} - Found ${games.length} games so far`);
      }
    } catch (err) {
      // Skip dates with errors
    }

    current.setDate(current.getDate() + 1);
    await sleep(50); // Small delay to avoid rate limiting
  }

  console.log(`\n${season.name}: Total ${games.length} games found`);
  return games.filter(g => g.status === 'final');
}

// Get play-by-play for a game
async function getPlayByPlay(gameId) {
  try {
    const url = `${ESPN_BASE}/summary?event=${gameId}`;
    const data = await fetchJSON(url);

    if (!data.plays || data.plays.length === 0) {
      return null;
    }

    // Process plays into minute-by-minute data
    const minuteData = new Array(48).fill(0);

    for (const play of data.plays) {
      if (play.scoreValue && play.scoreValue > 0) {
        // Parse period and clock to get minute
        const period = play.period?.number || 1;
        const clock = play.clock?.displayValue || '12:00';

        const [minutes, seconds] = clock.split(':').map(Number);
        const minutesRemaining = minutes + (seconds > 0 ? 1 : 0);
        const minuteInPeriod = Math.max(0, 12 - minutesRemaining);
        const gameMinute = (period - 1) * 12 + minuteInPeriod;

        if (gameMinute >= 0 && gameMinute < 48) {
          minuteData[gameMinute] += play.scoreValue;
        }
      }
    }

    return minuteData;
  } catch (err) {
    return null;
  }
}

// Main function
async function main() {
  console.log('🏀 Fetching NBA Play-by-Play Data\n');
  console.log('This will take several minutes...\n');

  const allGames = [];
  const seasonMetadata = [];

  // Fetch games for each season
  for (const season of SEASONS) {
    console.log(`\nFetching ${season.name} season...`);
    const games = await getGamesForSeason(season);
    allGames.push(...games);
    seasonMetadata.push({
      season: season.name,
      games: games.length,
      startDate: season.startDate,
      endDate: season.endDate
    });
  }

  console.log(`\nTotal games to process: ${allGames.length}`);
  console.log('Fetching play-by-play data for each game...\n');

  // Fetch play-by-play for all games
  const gamesData = {};
  let processed = 0;
  let failed = 0;

  const BATCH_SIZE = 20;
  const BATCH_DELAY = 1000;
  const GAME_DELAY = 100;

  for (let i = 0; i < allGames.length; i += BATCH_SIZE) {
    const batch = allGames.slice(i, i + BATCH_SIZE);

    for (const game of batch) {
      const playByPlay = await getPlayByPlay(game.id);

      if (playByPlay) {
        gamesData[game.id] = {
          d: game.date,
          s: game.season,
          h: game.homeTeam,
          a: game.awayTeam,
          hs: game.homeScore,
          as: game.awayScore,
          m: playByPlay
        };
      } else {
        failed++;
      }

      processed++;
      process.stdout.write(`\rProcessed: ${processed}/${allGames.length} (${Math.round(processed/allGames.length*100)}%) - Failed: ${failed}`);

      await sleep(GAME_DELAY);
    }

    await sleep(BATCH_DELAY);
  }

  console.log('\n\nCreating output file...');

  // Create final data structure
  const outputData = {
    version: '1.0.0',
    lastUpdated: new Date().toISOString(),
    metadata: {
      totalGames: Object.keys(gamesData).length,
      seasons: seasonMetadata
    },
    games: gamesData
  };

  // Ensure directory exists
  const dir = path.dirname(OUTPUT_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Write to file
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(outputData, null, 2));

  const fileSizeKB = (fs.statSync(OUTPUT_FILE).size / 1024).toFixed(2);

  console.log(`\n✅ Done!`);
  console.log(`📁 Saved to: ${OUTPUT_FILE}`);
  console.log(`📊 Total games: ${Object.keys(gamesData).length}`);
  console.log(`💾 File size: ${fileSizeKB} KB`);
  console.log(`❌ Failed: ${failed} games`);
}

main().catch(console.error);
