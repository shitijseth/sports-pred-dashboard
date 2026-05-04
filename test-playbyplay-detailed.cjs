/**
 * Enhanced test script with data visualization
 *
 * Run with: node test-playbyplay-detailed.cjs
 *
 * Outputs:
 * - Console logs with data structure
 * - JSON files with sample data
 * - HTML visualization report
 */

const axios = require('axios');
const fs = require('fs');
const path = require('path');

// Format date for ESPN API (YYYYMMDD)
function formatDateForESPN(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

// Create output directory
const outputDir = path.join(__dirname, 'test-output');
if (!fs.existsSync(outputDir)) {
  fs.mkdirSync(outputDir);
}

// Fetch and save raw API response
async function getRawGameData(gameId, filename) {
  try {
    const response = await axios.get(
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`
    );

    // Save full response
    fs.writeFileSync(
      path.join(outputDir, `${filename}_full.json`),
      JSON.stringify(response.data, null, 2)
    );

    // Save just plays array
    if (response.data.plays) {
      fs.writeFileSync(
        path.join(outputDir, `${filename}_plays.json`),
        JSON.stringify(response.data.plays.slice(0, 50), null, 2) // First 50 plays
      );
    }

    return response.data;
  } catch (error) {
    console.error('Error fetching game data:', error.message);
    return null;
  }
}

// Process play-by-play data
function processPlayByPlay(plays) {
  const minuteByMinuteData = {};
  const playsWithScoring = [];

  plays.forEach((play) => {
    if (!play.scoreValue || play.scoreValue === 0) return;

    // Extract period and clock
    const period = play.period?.number || 1;
    const clock = play.clock?.displayValue || '12:00';

    // Parse clock (format: "MM:SS")
    const [minutes, seconds] = clock.split(':').map(Number);
    const minutesRemaining = minutes + (seconds > 0 ? 1 : 0);
    const minuteInGame = (period - 1) * 12 + (12 - minutesRemaining) + 1;

    // Store scoring play details
    playsWithScoring.push({
      minute: minuteInGame,
      period,
      clock,
      scoreValue: play.scoreValue,
      text: play.text,
      type: play.type?.text,
      homeScore: play.homeScore,
      awayScore: play.awayScore
    });

    // Aggregate by minute
    if (!minuteByMinuteData[minuteInGame]) {
      minuteByMinuteData[minuteInGame] = 0;
    }
    minuteByMinuteData[minuteInGame] += play.scoreValue;
  });

  // Convert to array format
  const result = [];
  for (let minute = 1; minute <= 48; minute++) {
    result.push({
      minute,
      points: minuteByMinuteData[minute] || 0,
    });
  }

  return { minuteByMinute: result, scoringPlays: playsWithScoring };
}

// Create visual chart in console
function printMinuteChart(data, maxWidth = 60) {
  const maxPoints = Math.max(...data.map(d => d.points));

  console.log('\n📊 MINUTE-BY-MINUTE SCORING CHART');
  console.log('='.repeat(maxWidth + 15));

  for (let i = 0; i < data.length; i++) {
    const minute = data[i].minute;
    const points = data[i].points;
    const barWidth = Math.round((points / maxPoints) * maxWidth);
    const bar = '█'.repeat(barWidth);
    const quarter = Math.ceil(minute / 12);

    console.log(
      `Q${quarter} M${String(minute).padStart(2, '0')} | ${bar} ${points} pts`
    );
  }

  console.log('='.repeat(maxWidth + 15));
}

// Create HTML report
function createHTMLReport(testResults) {
  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Play-by-Play Test Results</title>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      max-width: 1200px;
      margin: 0 auto;
      padding: 20px;
      background: #0a0e1a;
      color: #f3f4f6;
    }
    h1 { color: #5b8def; }
    h2 { color: #8b5cf6; border-bottom: 2px solid #1f2937; padding-bottom: 10px; }
    .game-card {
      background: #0f1419;
      border: 1px solid #1f2937;
      border-radius: 12px;
      padding: 20px;
      margin: 20px 0;
    }
    .chart {
      margin: 20px 0;
      background: #1a1f2e;
      padding: 15px;
      border-radius: 8px;
    }
    .bar-container {
      display: flex;
      align-items: center;
      margin: 4px 0;
      font-size: 12px;
      font-family: monospace;
    }
    .bar-label {
      width: 60px;
      color: #9ca3af;
    }
    .bar {
      height: 20px;
      background: linear-gradient(90deg, #5b8def, #8b5cf6);
      border-radius: 4px;
      margin-right: 10px;
      transition: all 0.3s;
    }
    .bar:hover {
      opacity: 0.8;
    }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 15px;
      margin: 20px 0;
    }
    .stat-card {
      background: #1a1f2e;
      padding: 15px;
      border-radius: 8px;
      border: 1px solid #1f2937;
    }
    .stat-label {
      font-size: 12px;
      color: #9ca3af;
      text-transform: uppercase;
      letter-spacing: 1px;
    }
    .stat-value {
      font-size: 24px;
      font-weight: bold;
      color: #5b8def;
      margin-top: 5px;
    }
    .success { color: #10b981; }
    .warning { color: #f59e0b; }
    code {
      background: #1a1f2e;
      padding: 2px 6px;
      border-radius: 4px;
      font-size: 13px;
    }
  </style>
</head>
<body>
  <h1>🏀 NBA Play-by-Play API Test Results</h1>

  <div class="stats">
    <div class="stat-card">
      <div class="stat-label">Games Tested</div>
      <div class="stat-value">${testResults.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Success Rate</div>
      <div class="stat-value success">${testResults.filter(r => r.success).length}/${testResults.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Avg Accuracy</div>
      <div class="stat-value">${(testResults.reduce((sum, r) => sum + (r.accuracy || 0), 0) / testResults.length).toFixed(1)}%</div>
    </div>
  </div>

  ${testResults.map((result, i) => `
    <div class="game-card">
      <h2>Game ${i + 1}: ${result.teams}</h2>

      <div class="stats">
        <div class="stat-card">
          <div class="stat-label">Game ID</div>
          <div class="stat-value" style="font-size: 16px;">${result.gameId}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Plays Processed</div>
          <div class="stat-value">${result.playsCount || 'N/A'}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Points Tracked</div>
          <div class="stat-value">${result.totalPoints || 0}/${result.expectedTotal || 0}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Accuracy</div>
          <div class="stat-value ${result.accuracy >= 90 ? 'success' : 'warning'}">${result.accuracy?.toFixed(1) || 0}%</div>
        </div>
      </div>

      ${result.minuteByMinute ? `
        <div class="chart">
          <h3>Minute-by-Minute Scoring</h3>
          ${result.minuteByMinute.map(m => {
            const maxPoints = Math.max(...result.minuteByMinute.map(d => d.points));
            const width = maxPoints > 0 ? (m.points / maxPoints) * 100 : 0;
            const quarter = Math.ceil(m.minute / 12);
            return `
              <div class="bar-container">
                <span class="bar-label">Q${quarter} M${String(m.minute).padStart(2, '0')}</span>
                <div class="bar" style="width: ${width}%;" title="${m.points} points"></div>
                <span>${m.points} pts</span>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      <p><strong>Data Files:</strong></p>
      <ul>
        <li><code>game${i + 1}_full.json</code> - Complete API response</li>
        <li><code>game${i + 1}_plays.json</code> - First 50 plays with details</li>
        <li><code>game${i + 1}_processed.json</code> - Processed minute-by-minute data</li>
      </ul>
    </div>
  `).join('')}

  <div style="margin-top: 40px; padding: 20px; background: #1a1f2e; border-radius: 8px;">
    <h2>💡 How to Use This Data</h2>
    <ol>
      <li>Check the JSON files in <code>test-output/</code> folder</li>
      <li>Look at <code>*_plays.json</code> to see raw play structure</li>
      <li>Look at <code>*_processed.json</code> to see aggregated minute-by-minute format</li>
      <li>This format is what we'll use for the baseline calculation</li>
    </ol>
  </div>
</body>
</html>
  `;

  fs.writeFileSync(path.join(outputDir, 'report.html'), html);
  console.log(`\n📄 HTML report saved: ${path.join(outputDir, 'report.html')}`);
}

// Main test function
async function testHistoricalPlayByPlay() {
  console.log('🧪 Enhanced Play-by-Play API Test with Data Visualization\n');
  console.log('='.repeat(70));

  try {
    const testDate = new Date(2025, 0, 10);
    const dateStr = formatDateForESPN(testDate);

    console.log(`\n📅 Fetching games from ${testDate.toDateString()}...`);
    const response = await axios.get(
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${dateStr}`
    );

    const completedGames = response.data.events?.filter(
      (e) => e.status.type.state === 'post'
    ) || [];

    if (completedGames.length === 0) {
      console.log('⚠️  No completed games found on this date.');
      return;
    }

    console.log(`✅ Found ${completedGames.length} completed games\n`);

    // Test first 3 games with detailed output
    const testGames = completedGames.slice(0, 3);
    const testResults = [];

    for (let i = 0; i < testGames.length; i++) {
      const game = testGames[i];
      const gameId = game.id;
      const competition = game.competitions[0];
      const homeTeam = competition.competitors.find((c) => c.homeAway === 'home');
      const awayTeam = competition.competitors.find((c) => c.homeAway === 'away');
      const expectedTotal = parseInt(homeTeam.score) + parseInt(awayTeam.score);
      const teams = `${awayTeam.team.abbreviation} @ ${homeTeam.team.abbreviation}`;

      console.log('\n' + '='.repeat(70));
      console.log(`[${i + 1}/${testGames.length}] ${teams}`);
      console.log('='.repeat(70));

      // Fetch and save raw data
      console.log('\n📥 Fetching raw API data...');
      const rawData = await getRawGameData(gameId, `game${i + 1}`);

      if (!rawData || !rawData.plays) {
        console.log('❌ No data available');
        testResults.push({
          success: false,
          gameId,
          teams,
          expectedTotal
        });
        continue;
      }

      console.log(`   Total plays in response: ${rawData.plays.length}`);
      console.log(`   ✅ Saved: game${i + 1}_full.json (${(JSON.stringify(rawData).length / 1024).toFixed(1)} KB)`);
      console.log(`   ✅ Saved: game${i + 1}_plays.json (first 50 plays)`);

      // Process plays
      console.log('\n⚙️  Processing play-by-play data...');
      const { minuteByMinute, scoringPlays } = processPlayByPlay(rawData.plays);

      // Save processed data
      const processedData = {
        gameId,
        teams,
        finalScore: `${awayTeam.score} - ${homeTeam.score}`,
        minuteByMinute,
        scoringPlays: scoringPlays.slice(0, 20), // First 20 scoring plays
        summary: {
          totalPlays: rawData.plays.length,
          scoringPlays: scoringPlays.length,
          minutesWithData: minuteByMinute.filter(m => m.points > 0).length,
          totalPointsTracked: minuteByMinute.reduce((sum, m) => sum + m.points, 0),
          expectedTotal
        }
      };

      fs.writeFileSync(
        path.join(outputDir, `game${i + 1}_processed.json`),
        JSON.stringify(processedData, null, 2)
      );
      console.log(`   ✅ Saved: game${i + 1}_processed.json`);

      // Display results
      const totalPoints = minuteByMinute.reduce((sum, m) => sum + m.points, 0);
      const accuracy = ((totalPoints / expectedTotal) * 100);

      console.log('\n📊 RESULTS:');
      console.log(`   Scoring plays: ${scoringPlays.length}`);
      console.log(`   Points tracked: ${totalPoints}/${expectedTotal} (${accuracy.toFixed(1)}%)`);
      console.log(`   Minutes with data: ${minuteByMinute.filter(m => m.points > 0).length}/48`);

      // Show sample scoring plays
      console.log('\n📝 Sample Scoring Plays (first 5):');
      scoringPlays.slice(0, 5).forEach((play, idx) => {
        console.log(`   ${idx + 1}. Q${play.period} ${play.clock} - ${play.scoreValue}pts - ${play.text?.substring(0, 60)}...`);
      });

      // Print visual chart
      printMinuteChart(minuteByMinute);

      testResults.push({
        success: true,
        gameId,
        teams,
        playsCount: rawData.plays.length,
        totalPoints,
        expectedTotal,
        accuracy,
        minuteByMinute
      });

      // Delay between games
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    // Create HTML report
    console.log('\n' + '='.repeat(70));
    console.log('📄 Generating HTML Report...');
    createHTMLReport(testResults);

    console.log('\n' + '='.repeat(70));
    console.log('✅ TEST COMPLETE');
    console.log('='.repeat(70));
    console.log(`\n📁 All output saved to: ${outputDir}`);
    console.log('\nFiles created:');
    console.log('  - report.html (open in browser for visual report)');
    console.log('  - game*_full.json (complete API responses)');
    console.log('  - game*_plays.json (play-by-play details)');
    console.log('  - game*_processed.json (aggregated minute data)');
    console.log('\n💡 Open report.html in your browser to visualize the data!\n');

  } catch (error) {
    console.error('\n❌ Test failed with error:', error.message);
  }
}

// Run the test
testHistoricalPlayByPlay();
