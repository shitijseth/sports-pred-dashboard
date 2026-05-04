/**
 * XGBoost In-Browser Inferencer
 * ==============================
 * Loads xgb_home.json, xgb_away.json, model_metadata.json, and
 * team_encoder.json via fetch('/data/...') and performs tree traversal
 * entirely in TypeScript — zero npm runtime dependencies.
 *
 * The XGBoost JSON format stores each tree as a flat list of nodes under
 * model.learner.gradient_booster.model.trees[].
 */

// ── XGBoost JSON types ────────────────────────────────────────────────────────

interface XGBNode {
  nodeid: number
  depth?: number
  split?: string          // feature name
  split_condition?: number
  yes?: number            // child node id if condition true (feature < split_condition)
  no?: number             // child node id if condition false
  missing?: number        // child node id for missing values
  leaf?: number           // leaf value (present only on leaf nodes)
  children?: XGBNode[]    // alternate tree representation (ignored)
}

interface XGBTree {
  id: number
  tree_param?: { num_nodes: string }
  nodes: XGBNode[]
}

interface XGBModel {
  learner: {
    learner_model_param: {
      base_score: string  // stored as hex-float in native format; we read from metadata instead
    }
    gradient_booster: {
      model: {
        trees: XGBTree[]
      }
    }
  }
}

// ── Metadata / encoder types ─────────────────────────────────────────────────

interface ModelMetadata {
  base_score_home: number
  base_score_away: number
  features: string[]
  n_features: number
  home_mae: number
  away_mae: number
  trained_at: string
}

interface TeamEncoder {
  ABB_TO_IDX: Record<string, number>
}

// ── Module-level cache (follows playByPlayStorage.ts pattern) ─────────────────

let _homeModel: XGBModel | null = null
let _awayModel: XGBModel | null = null
let _metadata: ModelMetadata | null = null
let _teamEncoder: TeamEncoder | null = null
let _loadAttempted = false

// ── Loader ────────────────────────────────────────────────────────────────────

async function loadModels(): Promise<boolean> {
  if (_homeModel && _awayModel && _metadata && _teamEncoder) return true
  if (_loadAttempted) return false
  _loadAttempted = true

  try {
    const [homeRes, awayRes, metaRes, encRes] = await Promise.all([
      fetch('/data/xgb_home.json'),
      fetch('/data/xgb_away.json'),
      fetch('/data/model_metadata.json'),
      fetch('/data/team_encoder.json'),
    ])

    if (!homeRes.ok || !awayRes.ok || !metaRes.ok || !encRes.ok) {
      console.warn('XGBInferencer: one or more model files not found — will use pace-blend fallback')
      return false
    }

    _homeModel  = await homeRes.json() as XGBModel
    _awayModel  = await awayRes.json() as XGBModel
    _metadata   = await metaRes.json() as ModelMetadata
    _teamEncoder = await encRes.json() as TeamEncoder

    console.log(`XGBInferencer: loaded models (features=${_metadata.n_features}, home_mae=${_metadata.home_mae}, away_mae=${_metadata.away_mae})`)
    return true
  } catch (err) {
    console.warn('XGBInferencer: failed to load model files:', err)
    return false
  }
}

// ── Tree traversal ────────────────────────────────────────────────────────────

function traverseTree(nodes: XGBNode[], featureVec: Record<string, number>): number {
  // Build a fast nodeid→node map
  const nodeMap = new Map<number, XGBNode>()
  for (const node of nodes) {
    nodeMap.set(node.nodeid, node)
  }

  let current = nodeMap.get(0)
  while (current) {
    if (current.leaf !== undefined) {
      return current.leaf
    }

    if (
      current.split === undefined ||
      current.split_condition === undefined ||
      current.yes === undefined ||
      current.no === undefined
    ) {
      break
    }

    const val = featureVec[current.split]
    let nextId: number

    if (val === undefined || val === null || Number.isNaN(val)) {
      // missing value — follow the missing branch
      nextId = current.missing ?? current.yes
    } else if (val < current.split_condition) {
      nextId = current.yes
    } else {
      nextId = current.no
    }

    current = nodeMap.get(nextId)
  }

  return 0  // should not reach here on valid model
}

function predictFromModel(
  model: XGBModel,
  baseScore: number,
  featureVec: Record<string, number>
): number {
  const trees = model.learner.gradient_booster.model.trees
  let sum = baseScore
  for (const tree of trees) {
    sum += traverseTree(tree.nodes, featureVec)
  }
  return sum
}

// ── Feature vector construction ───────────────────────────────────────────────

const LEAGUE_AVG_PACE  = 220.0
const QUARTER_SECONDS  = 720
const GAME_SECONDS     = 2880
const SEASON_IDX: Record<string, number> = { '2022-23': 0, '2023-24': 1, '2024-25': 2 }

interface TeamStrengthEntry {
  avgScored: number
  avgAllowed: number
}

function buildFeatureVector(
  quarter: number,
  minutesInQuarter: number,
  homeScore: number,
  awayScore: number,
  homeAbb: string,
  awayAbb: string,
  teamStats: Map<string, TeamStrengthEntry>,
  seasonIdx: number,
  month: number,
  recentScoring: {
    homePtsLast2Min: number
    awayPtsLast2Min: number
    ptsLast5Min: number
    ptsLast30s?: number
  },
  abb_to_idx: Record<string, number>
): Record<string, number> {

  const elapsed = (quarter - 1) * QUARTER_SECONDS + minutesInQuarter * 60
  const game_progress    = elapsed / GAME_SECONDS
  const elapsed_min      = elapsed / 60
  const sec_in_quarter   = minutesInQuarter * 60
  const quarter_progress = sec_in_quarter / QUARTER_SECONDS
  const remaining_sec    = GAME_SECONDS - elapsed
  const is_second_half   = elapsed > GAME_SECONDS / 2 ? 1 : 0

  const current_total  = homeScore + awayScore
  const score_diff     = homeScore - awayScore
  const abs_score_diff = Math.abs(score_diff)
  const home_pct       = current_total > 0 ? homeScore / current_total : 0.5
  const is_tied        = score_diff === 0 ? 1 : 0

  const current_pace = game_progress > 0 ? current_total / game_progress : LEAGUE_AVG_PACE
  const home_pace    = game_progress > 0 ? homeScore / game_progress    : LEAGUE_AVG_PACE / 2
  const away_pace    = game_progress > 0 ? awayScore / game_progress    : LEAGUE_AVG_PACE / 2
  const pace_vs_avg  = current_pace - LEAGUE_AVG_PACE

  const { homePtsLast2Min, awayPtsLast2Min, ptsLast5Min, ptsLast30s = 0 } = recentScoring
  const pts_last_2min      = homePtsLast2Min + awayPtsLast2Min
  const momentum_diff      = homePtsLast2Min - awayPtsLast2Min

  const home_team_idx = abb_to_idx[homeAbb] ?? 0
  const away_team_idx = abb_to_idx[awayAbb] ?? 0

  const hStr = teamStats.get(homeAbb)
  const aStr = teamStats.get(awayAbb)
  const home_avg_scored  = hStr?.avgScored  ?? 110.0
  const home_avg_allowed = hStr?.avgAllowed ?? 110.0
  const away_avg_scored  = aStr?.avgScored  ?? 110.0
  const away_avg_allowed = aStr?.avgAllowed ?? 110.0
  const expected_total   = (home_avg_scored + away_avg_allowed + away_avg_scored + home_avg_allowed) / 2
  const expected_diff    = (home_avg_scored + away_avg_allowed - away_avg_scored - home_avg_allowed) / 2

  return {
    elapsed_sec:        elapsed,
    elapsed_min,
    game_progress,
    quarter,
    sec_in_quarter,
    quarter_progress,
    remaining_sec,
    is_second_half,
    current_home:       homeScore,
    current_away:       awayScore,
    current_total,
    score_diff,
    abs_score_diff,
    home_pct,
    is_tied,
    current_pace,
    home_pace,
    away_pace,
    q1_total_pts:       0,   // not available at runtime without play history
    q2_total_pts:       0,
    q3_total_pts:       0,
    q1_home_pts:        0,
    q1_away_pts:        0,
    pace_vs_avg,
    pace_delta:         0,   // not available at runtime without detailed history
    pts_last_30s:       ptsLast30s,
    pts_last_2min,
    pts_last_5min:      ptsLast5Min,
    home_pts_last_2min: homePtsLast2Min,
    away_pts_last_2min: awayPtsLast2Min,
    momentum_diff,
    home_team_idx,
    away_team_idx,
    home_avg_scored,
    home_avg_allowed,
    away_avg_scored,
    away_avg_allowed,
    expected_total,
    expected_diff,
    season_idx:         seasonIdx,
    month,
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface XGBPredictResult {
  predictedFinalHomeScore: number
  predictedFinalAwayScore: number
  confidence: number
  modelSource: 'xgboost'
}

export async function xgbPredict(
  gameState: { quarter: number; minutesInQuarter: number; homeScore: number; awayScore: number },
  homeAbb: string,
  awayAbb: string,
  teamStats: Map<string, { avgScored: number; avgAllowed: number }>,
  seasonIdx: number,
  recentScoring: {
    homePtsLast2Min: number
    awayPtsLast2Min: number
    ptsLast5Min: number
    ptsLast30s?: number
  } = { homePtsLast2Min: 0, awayPtsLast2Min: 0, ptsLast5Min: 0 }
): Promise<XGBPredictResult> {

  const loaded = await loadModels()
  if (!loaded || !_homeModel || !_awayModel || !_metadata || !_teamEncoder) {
    throw new Error('XGBoost models not available')
  }

  const month = new Date().getMonth() + 1  // 1-based

  const featureVec = buildFeatureVector(
    gameState.quarter,
    gameState.minutesInQuarter,
    gameState.homeScore,
    gameState.awayScore,
    homeAbb,
    awayAbb,
    teamStats,
    seasonIdx,
    month,
    recentScoring,
    _teamEncoder.ABB_TO_IDX
  )

  // Only pass the features the model was trained on
  const selectedVec: Record<string, number> = {}
  for (const feat of _metadata.features) {
    selectedVec[feat] = featureVec[feat] ?? 0
  }

  const rawHome = predictFromModel(_homeModel, _metadata.base_score_home, selectedVec)
  const rawAway = predictFromModel(_awayModel, _metadata.base_score_away, selectedVec)

  // Clamp predictions to plausible range
  const predictedFinalHomeScore = Math.round(Math.max(gameState.homeScore, Math.min(180, rawHome)))
  const predictedFinalAwayScore = Math.round(Math.max(gameState.awayScore, Math.min(180, rawAway)))

  const elapsed      = (gameState.quarter - 1) * QUARTER_SECONDS + gameState.minutesInQuarter * 60
  const gameProgress = elapsed / GAME_SECONDS
  // Confidence rises from 0.45 at tip-off to 0.80 at minute 40, capped at 0.90
  const confidence   = Math.min(0.90, 0.45 + gameProgress * 0.35)

  return {
    predictedFinalHomeScore,
    predictedFinalAwayScore,
    confidence,
    modelSource: 'xgboost',
  }
}

/** Reset the module-level cache (useful for testing). */
export function resetXGBCache(): void {
  _homeModel    = null
  _awayModel    = null
  _metadata     = null
  _teamEncoder  = null
  _loadAttempted = false
}
