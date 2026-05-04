/**
 * Test script to verify ESPN play-by-play API works for historical games
 *
 * Run with: node test-playbyplay.js
 */

const axios = require('axios');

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
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`
    );

    if (!response.data.plays) {
      return { success: false, reason: 'No plays data in response' };
    }

    // Process all plays and extract scoring plays
    const minuteByMinuteData = {};

    response.data.plays.forEach((play) => {
      if (!play.scoreValue || play.scoreValue === 0) return;

      // Extract period and clock
      const period = play.period?.number || 1;
      const clock = play.clock?.displayValue || '12:00';

      // Parse clock (format: "MM:SS")
      const [minutes, seconds] = clock.split(':').map(Number);
      const minutesRemaining = minutes + (seconds > 0 ? 1 : 0);
      const minuteInGame = (period - 1) * 12 + (12 - minutesRemaining) + 1;

      // Initialize minute bucket if not exists
      if (!minuteByMinuteData[minuteInGame]) {
        minuteByMinuteData[minuteInGame] = 0;
      }

      // Add points to this minute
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

    const totalPoints = result.reduce((sum, min) => sum + min.points, 0);

    return {
      success: true,
      data: result,
      totalPoints,
      playsCount: response.data.plays.length
    };
  } catch (error) {
    return {
      success: false,
      reason: error.message,
      error: error.response?.status || 'Unknown error'
    };
  }
}

// Main test function
async function testHistoricalPlayByPlay() {
  console.log('🧪 Testing ESPN Play-by-Play API for Historical Games\n');
  console.log('='.repeat(60));

  try {
    // Test with a recent date (Jan 10, 2025)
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
      console.log('💡 Try changing the test date in the script.');
      return;
    }

    console.log(`✅ Found ${completedGames.length} completed games\n`);
    console.log('='.repeat(60));

    // Test first 5 games
    const testGames = completedGames.slice(0, 5);
    let successCount = 0;
    let failCount = 0;
    const results = [];

    for (let i = 0; i < testGames.length; i++) {
      const game = testGames[i];
      const gameId = game.id;
      const competition = game.competitions[0];
      const homeTeam = competition.competitors.find((c) => c.homeAway === 'home');
      const awayTeam = competition.competitors.find((c) => c.homeAway === 'away');
      const expectedTotal = parseInt(homeTeam.score) + parseInt(awayTeam.score);

      console.log(`\n[${i + 1}/${testGames.length}] Testing: ${awayTeam.team.abbreviation} @ ${homeTeam.team.abbreviation}`);
      console.log(`    Game ID: ${gameId}`);
      console.log(`    Final Score: ${awayTeam.score} - ${homeTeam.score} (Total: ${expectedTotal})`);

      const result = await getPlayByPlay(gameId);

      if (result.success) {
        const accuracy = ((result.totalPoints / expectedTotal) * 100).toFixed(1);
        console.log(`    ✅ SUCCESS`);
        console.log(`       - Plays processed: ${result.playsCount}`);
        console.log(`       - Points tracked: ${result.totalPoints}/${expectedTotal} (${accuracy}%)`);
        console.log(`       - Minutes with data: ${result.data.filter(m => m.points > 0).length}/48`);
        successCount++;
        results.push({ success: true, gameId, teams: `${awayTeam.team.abbreviation} @ ${homeTeam.team.abbreviation}` });
      } else {
        console.log(`    ❌ FAILED: ${result.reason}`);
        if (result.error) {
          console.log(`       - Error: ${result.error}`);
        }
        failCount++;
        results.push({ success: false, gameId, teams: `${awayTeam.team.abbreviation} @ ${homeTeam.team.abbreviation}`, reason: result.reason });
      }

      // Small delay to be respectful to API
      await new Promise((resolve) => setTimeout(resolve, 500));
    }

    // Print summary
    console.log('\n' + '='.repeat(60));
    console.log('📊 TEST RESULTS');
    console.log('='.repeat(60));
    console.log(`✅ Successful: ${successCount}/${testGames.length}`);
    console.log(`❌ Failed: ${failCount}/${testGames.length}`);
    console.log(`📈 Success Rate: ${((successCount / testGames.length) * 100).toFixed(1)}%`);

    console.log('\n' + '='.repeat(60));
    console.log('💡 CONCLUSION');
    console.log('='.repeat(60));

    if (successCount >= testGames.length * 0.8) {
      console.log('✅ Play-by-play API WORKS reliably for historical games!');
      console.log('✅ Option 1 (fetch all historical play-by-play) is FEASIBLE');
      console.log('\n📝 Next Steps:');
      console.log('   1. Implement play-by-play aggregation for all historical games');
      console.log('   2. Add localStorage caching to avoid re-fetching');
      console.log('   3. Add progress bar for initial load');
      console.log('   4. Replace simulated baseline with real aggregated data');
    } else if (successCount > 0) {
      console.log('⚠️  Play-by-play API works PARTIALLY for historical games');
      console.log(`⚠️  Success rate: ${((successCount / testGames.length) * 100).toFixed(1)}%`);
      console.log('\n📝 Recommendations:');
      console.log('   - Consider hybrid approach: real data where available, fallback for missing');
      console.log('   - Or use sample-based approach (Option 2) with fewer API calls');
    } else {
      console.log('❌ Play-by-play API does NOT work for historical games');
      console.log('❌ Option 1 is NOT feasible');
      console.log('\n📝 Alternative Options:');
      console.log('   - Keep simulated baseline (document it clearly)');
      console.log('   - Use pre-computed dataset');
      console.log('   - Find alternative API source');
    }

    console.log('\n' + '='.repeat(60) + '\n');

  } catch (error) {
    console.error('\n❌ Test failed with error:', error.message);
    if (error.response) {
      console.error('   Response status:', error.response.status);
      console.error('   Response data:', error.response.data);
    }
  }
}

// Run the test
testHistoricalPlayByPlay();
