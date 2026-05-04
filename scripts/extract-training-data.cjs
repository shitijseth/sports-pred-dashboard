/**
 * Extract 30-second training snapshots from ESPN play-by-play data.
 * Reads game list from public/data/playbyplay.json (already populated),
 * re-fetches ESPN summary endpoint for each game to obtain per-play running
 * scores, then generates a snapshot row every 30 seconds of game time.
 *
 * Run with: node scripts/extract-training-data.cjs
 *
 * Outputs:
 *   public/data/training_snapshots.json
 *   public/data/team_encoder.json
 */

'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

// ── Paths ────────────────────────────────────────────────────────────────────
const PLAYBYPLAY_FILE   = path.join(__dirname, '..', 'public', 'data', 'playbyplay.json');
const SNAPSHOTS_FILE    = path.join(__dirname, '..', 'public', 'data', 'training_snapshots.json');
const ENCODER_FILE      = path.join(__dirname, '..', 'public', 'data', 'team_encoder.json');

// ── Constants ─────────────────────────────────────────────────────────────────
const ESPN_BASE         = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const QUARTER_SECONDS   = 720;        // 12 min × 60s
const GAME_SECONDS      = 2880;       // 48 min regulation
const SNAPSHOT_INTERVAL = 30;         // seconds between snapshots
const BATCH_SIZE        = 20;
const GAME_DELAY_MS     = 100;
const BATCH_DELAY_MS    = 1000;

// ── ESPN abbreviation normalisation (mirrors nbaApi.ts) ──────────────────────
const ABB_NORMALISE = {
  GS:   'GSW',
  SA:   'SAS',
  NY:   'NYK',
  NO:   'NOP',
  UTAH: 'UTA',
  PHX:  'PHO',
  // already correct but keep for safety
  GSW:  'GSW',
  SAS:  'SAS',
  NYK:  'NYK',
  NOP:  'NOP',
  UTA:  'UTA',
  PHO:  'PHO',
};

function normaliseAbb(abb) {
  if (!abb) return 'UNK';
  const upper = abb.toUpperCase();
  return ABB_NORMALISE[upper] || upper;
}

// ── HTTP helper ───────────────────────────────────────────────────────────────
function fetchJSON(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchJSON(res.headers.location).then(resolve).catch(reject);
      }
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); }
        catch (e) { reject(new Error(`JSON parse error from ${url}: ${e.message}`)); }
      });
    }).on('error', reject).on('timeout', () => reject(new Error(`Timeout fetching ${url}`)));
  });
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// ── Clock conversion ──────────────────────────────────────────────────────────
/**
 * Convert ESPN clock + period to absolute elapsed seconds (0–2880).
 * clock format: "MM:SS" = time REMAINING in period.
 */
function clockToElapsedSeconds(clockStr, period) {
  if (!clockStr || period < 1 || period > 4) return null;
  const parts = clockStr.split(':');
  if (parts.length !== 2) return null;
  const minRemaining = parseInt(parts[0], 10);
  const secRemaining = parseInt(parts[1], 10);
  if (isNaN(minRemaining) || isNaN(secRemaining)) return null;

  const secondsRemaining = minRemaining * 60 + secRemaining;
  const elapsedInQuarter = QUARTER_SECONDS - secondsRemaining;
  return (period - 1) * QUARTER_SECONDS + Math.max(0, elapsedInQuarter);
}

// ── Per-game snapshot generation ─────────────────────────────────────────────
/**
 * Fetch the ESPN summary for a game, convert plays to (elapsed_sec, homeScore,
 * awayScore) triples, then generate a snapshot row every SNAPSHOT_INTERVAL
 * seconds.
 *
 * Returns an array of row objects or null on failure.
 */
async function extractGameSnapshots(gameId, gameMeta) {
  try {
    const url = `${ESPN_BASE}/summary?event=${gameId}`;
    const data = await fetchJSON(url);

    if (!data.plays || data.plays.length === 0) return null;

    // Build a timeline: each entry is {elapsed_sec, homeScore, awayScore}
    // ESPN plays carry homeScore/awayScore as running totals on some entries.
    const timeline = [];

    for (const play of data.plays) {
      const period = play.period?.number;
      const clock  = play.clock?.displayValue;
      if (!period || !clock) continue;
      if (period > 4) continue;          // skip OT for now

      const elapsed = clockToElapsedSeconds(clock, period);
      if (elapsed === null) continue;

      // Only plays that carry explicit running totals are useful
      const homeScore = play.homeScore ?? play.home?.score ?? null;
      const awayScore = play.awayScore ?? play.away?.score ?? null;
      if (homeScore === null || awayScore === null) continue;

      timeline.push({
        elapsed_sec: elapsed,
        homeScore:   Number(homeScore),
        awayScore:   Number(awayScore),
      });
    }

    if (timeline.length === 0) return null;

    // Sort by elapsed (in case they arrive out of order)
    timeline.sort((a, b) => a.elapsed_sec - b.elapsed_sec);

    // Final scores from gameMeta
    const finalHome = gameMeta.hs;
    const finalAway = gameMeta.as;

    // Generate snapshot rows
    const rows = [];
    const homeAbb  = normaliseAbb(gameMeta.h);
    const awayAbb  = normaliseAbb(gameMeta.a);
    const season   = gameMeta.s;
    const dateStr  = gameMeta.d;  // "YYYY-MM-DD"

    for (let t = SNAPSHOT_INTERVAL; t < GAME_SECONDS; t += SNAPSHOT_INTERVAL) {
      // Find last play with elapsed_sec <= t
      let idx = -1;
      for (let i = timeline.length - 1; i >= 0; i--) {
        if (timeline[i].elapsed_sec <= t) { idx = i; break; }
      }

      if (idx === -1) continue;                        // no play yet
      const { homeScore, awayScore } = timeline[idx];
      if (homeScore === 0 && awayScore === 0) continue; // pre-tip / no scores yet

      rows.push({
        game_id:      String(gameId),
        elapsed_sec:  t,
        home_team:    homeAbb,
        away_team:    awayAbb,
        season,
        date:         dateStr,
        current_home: homeScore,
        current_away: awayScore,
        label_home:   finalHome,
        label_away:   finalAway,
      });
    }

    return rows.length > 0 ? rows : null;
  } catch (err) {
    return null;
  }
}

// ── Team encoder ──────────────────────────────────────────────────────────────
function buildTeamEncoder(rows) {
  const teams = new Set();
  for (const row of rows) {
    teams.add(row.home_team);
    teams.add(row.away_team);
  }
  const sorted = Array.from(teams).sort();
  const ABB_TO_IDX = {};
  sorted.forEach((t, i) => { ABB_TO_IDX[t] = i; });
  return { ABB_TO_IDX };
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('=== NBA Training Snapshot Extractor ===\n');

  // Load game list from existing playbyplay.json
  if (!fs.existsSync(PLAYBYPLAY_FILE)) {
    console.error(`ERROR: ${PLAYBYPLAY_FILE} not found.`);
    console.error('Run "node scripts/fetch-playbyplay.cjs" first.');
    process.exit(1);
  }

  const playbyplay = JSON.parse(fs.readFileSync(PLAYBYPLAY_FILE, 'utf8'));
  const gamesMap   = playbyplay.games;
  const gameIds    = Object.keys(gamesMap);

  console.log(`Found ${gameIds.length} games in playbyplay.json`);
  console.log(`Generating snapshots every ${SNAPSHOT_INTERVAL}s → up to ${GAME_SECONDS / SNAPSHOT_INTERVAL - 1} rows/game\n`);

  const allRows = [];
  let processed = 0;
  let failed    = 0;
  const startTime = Date.now();

  for (let i = 0; i < gameIds.length; i += BATCH_SIZE) {
    const batch = gameIds.slice(i, i + BATCH_SIZE);

    for (const gameId of batch) {
      const meta = gamesMap[gameId];
      const rows = await extractGameSnapshots(gameId, meta);

      if (rows && rows.length > 0) {
        allRows.push(...rows);
      } else {
        failed++;
      }

      processed++;
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const eta = processed > 0
        ? ((gameIds.length - processed) * (Date.now() - startTime) / processed / 1000).toFixed(0)
        : '?';
      process.stdout.write(
        `\rProcessed: ${processed}/${gameIds.length} | Rows: ${allRows.length.toLocaleString()} | Failed: ${failed} | Elapsed: ${elapsed}s | ETA: ${eta}s   `
      );

      await sleep(GAME_DELAY_MS);
    }

    await sleep(BATCH_DELAY_MS);
  }

  console.log('\n');

  if (allRows.length === 0) {
    console.error('ERROR: No snapshot rows generated. Check ESPN API response format.');
    process.exit(1);
  }

  // Build team encoder
  const encoder = buildTeamEncoder(allRows);
  const teamCount = Object.keys(encoder.ABB_TO_IDX).length;

  // Write outputs
  const dir = path.dirname(SNAPSHOTS_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const output = {
    version:               '2.0.0',
    snapshotIntervalSeconds: SNAPSHOT_INTERVAL,
    totalRows:             allRows.length,
    generatedAt:           new Date().toISOString(),
    rows:                  allRows,
  };

  fs.writeFileSync(SNAPSHOTS_FILE, JSON.stringify(output));
  fs.writeFileSync(ENCODER_FILE,   JSON.stringify(encoder, null, 2));

  const snapshotSizeKB = (fs.statSync(SNAPSHOTS_FILE).size / 1024).toFixed(1);
  const encoderSizeKB  = (fs.statSync(ENCODER_FILE).size / 1024).toFixed(1);

  console.log('=== Done! ===');
  console.log(`Snapshot rows:   ${allRows.length.toLocaleString()}`);
  console.log(`Teams encoded:   ${teamCount}`);
  console.log(`Failed games:    ${failed}`);
  console.log(`Output: ${SNAPSHOTS_FILE} (${snapshotSizeKB} KB)`);
  console.log(`Output: ${ENCODER_FILE}  (${encoderSizeKB} KB)`);
}

main().catch(err => {
  console.error('\nFATAL:', err);
  process.exit(1);
});
