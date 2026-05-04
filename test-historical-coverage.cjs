/**
 * Test play-by-play API across different time periods
 *
 * Run with: node test-historical-coverage.cjs
 *
 * Tests games from various dates to verify:
 * - How far back data is available
 * - Data quality consistency over time
 * - Any gaps or missing periods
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

// Fetch play-by-play data for a game
async function getPlayByPlay(gameId) {
  try {
    const response = await axios.get(
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`,
      { timeout: 15000 }
    );

    if (!response.data.plays) {
      return { success: false, reason: 'No plays data in response' };
    }

    // Process plays
    const minuteByMinuteData = {};
    let scoringPlaysCount = 0;

    response.data.plays.forEach((play) => {
      if (!play.scoreValue || play.scoreValue === 0) return;

      scoringPlaysCount++;
      const period = play.period?.number || 1;
      const clock = play.clock?.displayValue || '12:00';
      const [minutes, seconds] = clock.split(':').map(Number);
      const minutesRemaining = minutes + (seconds > 0 ? 1 : 0);
      const minuteInGame = (period - 1) * 12 + (12 - minutesRemaining) + 1;

      if (!minuteByMinuteData[minuteInGame]) {
        minuteByMinuteData[minuteInGame] = 0;
      }
      minuteByMinuteData[minuteInGame] += play.scoreValue;
    });

    const totalPoints = Object.values(minuteByMinuteData).reduce((sum, pts) => sum + pts, 0);
    const minutesWithData = Object.keys(minuteByMinuteData).length;

    return {
      success: true,
      data: {
        totalPlays: response.data.plays.length,
        scoringPlays: scoringPlaysCount,
        totalPoints,
        minutesWithData
      }
    };
  } catch (error) {
    return {
      success: false,
      reason: error.message,
      error: error.code || error.response?.status || 'Unknown'
    };
  }
}

// Test games from a specific date
async function testDate(date, label) {
  const dateStr = formatDateForESPN(date);

  console.log(`\n${'='.repeat(75)}`);
  console.log(`📅 ${label}: ${date.toDateString()} (${dateStr})`);
  console.log('='.repeat(75));

  try {
    const response = await axios.get(
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${dateStr}`,
      { timeout: 15000 }
    );

    const completedGames = response.data.events?.filter(
      (e) => e.status.type.state === 'post'
    ) || [];

    if (completedGames.length === 0) {
      console.log('⚠️  No completed games found on this date');
      return {
        date: date.toDateString(),
        dateStr,
        gamesFound: 0,
        gamesTested: 0,
        results: []
      };
    }

    console.log(`✅ Found ${completedGames.length} completed games`);

    // Test up to 3 games from this date
    const testGames = completedGames.slice(0, 3);
    const results = [];

    for (let i = 0; i < testGames.length; i++) {
      const game = testGames[i];
      const competition = game.competitions[0];
      const homeTeam = competition.competitors.find((c) => c.homeAway === 'home');
      const awayTeam = competition.competitors.find((c) => c.homeAway === 'away');
      const expectedTotal = parseInt(homeTeam.score) + parseInt(awayTeam.score);
      const teams = `${awayTeam.team.abbreviation} @ ${homeTeam.team.abbreviation}`;

      console.log(`\n[${i + 1}/${testGames.length}] ${teams} (${awayTeam.score}-${homeTeam.score})`);
      console.log(`    Game ID: ${game.id}`);

      const result = await getPlayByPlay(game.id);

      if (result.success) {
        const accuracy = ((result.data.totalPoints / expectedTotal) * 100);
        console.log(`    ✅ SUCCESS`);
        console.log(`       Plays: ${result.data.totalPlays} | Scoring: ${result.data.scoringPlays}`);
        console.log(`       Points: ${result.data.totalPoints}/${expectedTotal} (${accuracy.toFixed(1)}%)`);
        console.log(`       Minutes: ${result.data.minutesWithData}/48`);

        results.push({
          success: true,
          gameId: game.id,
          teams,
          expectedTotal,
          ...result.data,
          accuracy
        });
      } else {
        console.log(`    ❌ FAILED: ${result.reason}`);
        if (result.error) {
          console.log(`       Error: ${result.error}`);
        }

        results.push({
          success: false,
          gameId: game.id,
          teams,
          reason: result.reason
        });
      }

      // Delay between games
      await new Promise((resolve) => setTimeout(resolve, 800));
    }

    const successCount = results.filter(r => r.success).length;
    const avgAccuracy = results.filter(r => r.success).length > 0
      ? results.filter(r => r.success).reduce((sum, r) => sum + r.accuracy, 0) / results.filter(r => r.success).length
      : 0;

    console.log(`\n📊 Summary: ${successCount}/${results.length} successful (${avgAccuracy.toFixed(1)}% avg accuracy)`);

    return {
      date: date.toDateString(),
      dateStr,
      label,
      gamesFound: completedGames.length,
      gamesTested: results.length,
      successCount,
      avgAccuracy,
      results
    };

  } catch (error) {
    console.log(`❌ Failed to fetch games: ${error.message}`);
    return {
      date: date.toDateString(),
      dateStr,
      label,
      error: error.message,
      gamesFound: 0,
      gamesTested: 0,
      results: []
    };
  }
}

// Main test function
async function runHistoricalCoverageTest() {
  console.log('\n🧪 HISTORICAL PLAY-BY-PLAY DATA COVERAGE TEST\n');
  console.log('Testing ESPN API across different time periods...\n');

  // Define test dates across different periods
  const testDates = [
    { date: new Date(2025, 0, 10), label: 'Recent (2024-25 Season)' },
    { date: new Date(2024, 11, 15), label: 'Dec 2024 (2024-25 Season)' },
    { date: new Date(2024, 10, 1), label: 'Nov 2024 (Early 2024-25)' },
    { date: new Date(2024, 9, 24), label: 'Oct 2024 (Season Start)' },
    { date: new Date(2024, 2, 15), label: 'Mar 2024 (Late 2023-24)' },
    { date: new Date(2024, 0, 20), label: 'Jan 2024 (Mid 2023-24)' },
    { date: new Date(2023, 11, 10), label: 'Dec 2023 (Early 2023-24)' },
    { date: new Date(2023, 9, 25), label: 'Oct 2023 (2023-24 Start)' },
    { date: new Date(2023, 3, 15), label: 'Apr 2023 (2022-23 Playoffs)' },
    { date: new Date(2023, 0, 15), label: 'Jan 2023 (2022-23 Season)' },
  ];

  const allResults = [];

  for (const testPeriod of testDates) {
    const result = await testDate(testPeriod.date, testPeriod.label);
    allResults.push(result);

    // Delay between date requests
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  // Print comprehensive summary
  console.log('\n\n' + '='.repeat(75));
  console.log('📊 COMPREHENSIVE SUMMARY');
  console.log('='.repeat(75));

  const outputDir = path.join(__dirname, 'test-output');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir);
  }

  // Create summary table
  console.log('\n| Period                    | Games | Tested | Success | Avg Accuracy |');
  console.log('|---------------------------|-------|--------|---------|--------------|');

  allResults.forEach(result => {
    const label = (result.label || 'Unknown').padEnd(25);
    if (result.error) {
      console.log(`| ${label} | ERROR | -      | -       | -            |`);
    } else if (result.gamesFound === 0) {
      console.log(`| ${label} | 0     | -      | -       | -            |`);
    } else {
      const successRate = result.gamesTested > 0
        ? `${result.successCount}/${result.gamesTested}`
        : '-';
      const accuracy = result.avgAccuracy > 0
        ? `${result.avgAccuracy.toFixed(1)}%`
        : '-';
      console.log(`| ${label} | ${String(result.gamesFound).padEnd(5)} | ${String(result.gamesTested).padEnd(6)} | ${successRate.padEnd(7)} | ${accuracy.padEnd(12)} |`);
    }
  });

  // Calculate overall statistics
  const periodsWithData = allResults.filter(r => r.successCount > 0);
  const totalGamesTested = allResults.reduce((sum, r) => sum + r.gamesTested, 0);
  const totalSuccessful = allResults.reduce((sum, r) => sum + r.successCount, 0);
  const overallAccuracy = periodsWithData.length > 0
    ? periodsWithData.reduce((sum, r) => sum + r.avgAccuracy, 0) / periodsWithData.length
    : 0;

  console.log('\n' + '='.repeat(75));
  console.log('💡 KEY FINDINGS');
  console.log('='.repeat(75));

  console.log(`\n✅ Data Available For: ${periodsWithData.length}/${testDates.length} time periods`);
  console.log(`✅ Total Games Tested: ${totalGamesTested}`);
  console.log(`✅ Successful Fetches: ${totalSuccessful}/${totalGamesTested} (${((totalSuccessful/totalGamesTested)*100).toFixed(1)}%)`);
  console.log(`✅ Average Accuracy: ${overallAccuracy.toFixed(1)}%`);

  // Determine oldest available data
  const oldestWithData = periodsWithData.length > 0
    ? periodsWithData[periodsWithData.length - 1]
    : null;

  if (oldestWithData) {
    console.log(`\n📅 Oldest Data Found: ${oldestWithData.label} (${oldestWithData.date})`);
  }

  // Check for gaps
  const periodsWithoutData = allResults.filter(r => r.gamesFound === 0 || r.successCount === 0);
  if (periodsWithoutData.length > 0) {
    console.log(`\n⚠️  Periods Without Data (${periodsWithoutData.length}):`);
    periodsWithoutData.forEach(r => {
      console.log(`   - ${r.label} (${r.date})`);
    });
  }

  console.log('\n' + '='.repeat(75));
  console.log('🎯 RECOMMENDATION FOR IMPLEMENTATION');
  console.log('='.repeat(75));

  if (totalSuccessful / totalGamesTested >= 0.8 && periodsWithData.length >= 7) {
    console.log('\n✅ EXCELLENT: Play-by-play data is reliable across time periods!');
    console.log('\n📝 Recommendations:');
    console.log('   1. Safe to fetch play-by-play for all games in date range');
    console.log(`   2. Use games from ${oldestWithData?.label || 'recent periods'} onwards`);
    console.log('   3. Implement caching to avoid re-fetching');
    console.log('   4. Add fallback for occasional missing games');
  } else if (totalSuccessful / totalGamesTested >= 0.5) {
    console.log('\n⚠️  MODERATE: Play-by-play data available but with gaps');
    console.log('\n📝 Recommendations:');
    console.log('   1. Focus on more recent games (higher success rate)');
    console.log('   2. Use hybrid approach: real data + fallback');
    console.log('   3. Consider sample-based aggregation');
  } else {
    console.log('\n❌ LIMITED: Play-by-play data not consistently available');
    console.log('\n📝 Recommendations:');
    console.log('   1. Use only very recent games (last few months)');
    console.log('   2. Keep simulated baseline with clear documentation');
    console.log('   3. Or consider alternative data sources');
  }

  // Save detailed results to JSON
  const outputFile = path.join(outputDir, 'historical-coverage-report.json');
  fs.writeFileSync(outputFile, JSON.stringify({
    testDate: new Date().toISOString(),
    summary: {
      periodsWithData: periodsWithData.length,
      totalPeriodsTested: testDates.length,
      totalGamesTested,
      totalSuccessful,
      successRate: (totalSuccessful / totalGamesTested * 100).toFixed(1),
      overallAccuracy: overallAccuracy.toFixed(1),
      oldestDataFound: oldestWithData?.label || 'None'
    },
    detailedResults: allResults
  }, null, 2));

  console.log(`\n📄 Detailed report saved: ${outputFile}\n`);
}

// Run the test
runHistoricalCoverageTest();
