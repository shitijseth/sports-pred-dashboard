"""
XGBoost Training Script for NBA Score Prediction  (vectorized edition)
=======================================================================
Trains separate home-score and away-score regression models from
public/data/training_snapshots.json (produced by extract-training-data.cjs).

Key optimisation over v1: feature generation is fully vectorised.
Instead of a Python loop over 349k rows (each doing multiple O(n) scans),
we loop over 3,697 games and process each game's ~94 rows as a NumPy batch,
using np.searchsorted for all time-window lookups (O(log n) in C).
Expected speed-up: 50-100x over the original loop approach.

Pipeline:
  A) Vectorised feature generation (~41 features)
  B) Feature selection  (correlation filter + XGB importance filter)
  C) GroupKFold CV  (grouped by game_id, no leakage)
  D) RandomizedSearchCV  (60 iterations)
  E) Metrics report + model export

Outputs:
  public/data/xgb_home.json
  public/data/xgb_away.json
  public/data/model_metadata.json

Usage:
  python -u scripts/train_xgboost.py
"""

import json
import math
import os
import sys
import time
from datetime import datetime, timezone

import numpy as np
from sklearn.model_selection import GroupKFold, RandomizedSearchCV
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from xgboost import XGBRegressor

# ── Paths ─────────────────────────────────────────────────────────────────────
BASE_DIR       = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR       = os.path.join(BASE_DIR, "public", "data")
SNAPSHOTS_FILE = os.path.join(DATA_DIR, "training_snapshots.json")
ENCODER_FILE   = os.path.join(DATA_DIR, "team_encoder.json")
HOME_MODEL     = os.path.join(DATA_DIR, "xgb_home.json")
AWAY_MODEL     = os.path.join(DATA_DIR, "xgb_away.json")
METADATA_FILE  = os.path.join(DATA_DIR, "model_metadata.json")

LEAGUE_AVG_PACE = 220.0
QUARTER_SECONDS = 720
GAME_SECONDS    = 2880
SEASON_IDX      = {"2022-23": 0, "2023-24": 1, "2024-25": 2}

FEATURE_NAMES = [
    # time (8)
    "elapsed_sec", "elapsed_min", "game_progress", "quarter",
    "sec_in_quarter", "quarter_progress", "remaining_sec", "is_second_half",
    # score state (7)
    "current_home", "current_away", "current_total",
    "score_diff", "abs_score_diff", "home_pct", "is_tied",
    # pace (10)
    "current_pace", "home_pace", "away_pace",
    "q1_total_pts", "q2_total_pts", "q3_total_pts",
    "q1_home_pts", "q1_away_pts",
    "pace_vs_avg", "pace_delta",
    # momentum (6)
    "pts_last_30s", "pts_last_2min", "pts_last_5min",
    "home_pts_last_2min", "away_pts_last_2min", "momentum_diff",
    # team identity (2)
    "home_team_idx", "away_team_idx",
    # team strength (6)
    "home_avg_scored", "home_avg_allowed",
    "away_avg_scored", "away_avg_allowed",
    "expected_total", "expected_diff",
    # context (2)
    "season_idx", "month",
]
N_FEATURES_RAW = len(FEATURE_NAMES)  # 41


def log(msg):
    print(msg, flush=True)


# ─────────────────────────────────────────────────────────────────────────────
# A) VECTORISED FEATURE GENERATION
# ─────────────────────────────────────────────────────────────────────────────

def _score_at(elapsed_sorted, ch, ca, t_arr):
    """
    For each target time in t_arr (may be < 0), return the running
    (home_score, away_score) from the last play at or before that time.
    Uses np.searchsorted — O(log n) per element, executed in C.

    elapsed_sorted: 1-D float32 array, monotonically non-decreasing
    ch, ca        : 1-D float32 arrays, same length
    t_arr         : 1-D float32 array of target times
    Returns       : (h, a) each shape (len(t_arr),)
    """
    t_clip = np.maximum(0.0, t_arr)
    # 'right' gives insertion point after all equal values → last index ≤ t
    idx = np.searchsorted(elapsed_sorted, t_clip, side="right") - 1
    valid = idx >= 0
    idx_safe = np.where(valid, idx, 0)
    h = np.where(valid, ch[idx_safe], 0.0)
    a = np.where(valid, ca[idx_safe], 0.0)
    return h, a


def compute_game_features(game_rows, abb_to_idx, team_strength):
    """
    Vectorised feature computation for all rows of a single game.
    Returns a float32 array of shape (n_rows, N_FEATURES_RAW).
    """
    n = len(game_rows)

    # --- extract raw arrays (one pass over game_rows) -----------------------
    elapsed = np.array([r["elapsed_sec"]  for r in game_rows], dtype=np.float32)
    ch      = np.array([r["current_home"] for r in game_rows], dtype=np.float32)
    ca      = np.array([r["current_away"] for r in game_rows], dtype=np.float32)

    # elapsed must be sorted for searchsorted (guaranteed by caller)

    # ── time features ────────────────────────────────────────────────────────
    game_progress    = elapsed / GAME_SECONDS
    elapsed_min      = elapsed / 60.0
    quarter          = np.minimum(4, (elapsed / QUARTER_SECONDS).astype(np.int32) + 1).astype(np.float32)
    sec_in_quarter   = elapsed % QUARTER_SECONDS
    quarter_progress = sec_in_quarter / QUARTER_SECONDS
    remaining_sec    = GAME_SECONDS - elapsed
    is_second_half   = (elapsed > GAME_SECONDS / 2.0).astype(np.float32)

    # ── score state ──────────────────────────────────────────────────────────
    current_total  = ch + ca
    score_diff     = ch - ca
    abs_score_diff = np.abs(score_diff)
    home_pct       = np.where(current_total > 0, ch / current_total, 0.5)
    is_tied        = (score_diff == 0.0).astype(np.float32)

    # ── pace ─────────────────────────────────────────────────────────────────
    current_pace = np.where(game_progress > 0, current_total / game_progress, LEAGUE_AVG_PACE)
    home_pace    = np.where(game_progress > 0, ch / game_progress,            LEAGUE_AVG_PACE / 2)
    away_pace    = np.where(game_progress > 0, ca / game_progress,            LEAGUE_AVG_PACE / 2)
    pace_vs_avg  = current_pace - LEAGUE_AVG_PACE

    # pace_delta: points in last 3 min vs prior 3 min
    h_3m, a_3m = _score_at(elapsed, ch, ca, elapsed - 360.0)
    h_6m, a_6m = _score_at(elapsed, ch, ca, elapsed - 720.0)
    total_3m_ago = h_3m + a_3m
    total_6m_ago = h_6m + a_6m
    pace_delta   = np.maximum(0, current_total - total_3m_ago) \
                 - np.maximum(0, total_3m_ago  - total_6m_ago)

    # quarter-boundary times (broadcast as constant arrays)
    Q1 = np.full(n, float(QUARTER_SECONDS),     dtype=np.float32)
    Q2 = np.full(n, float(2 * QUARTER_SECONDS), dtype=np.float32)
    Q3 = np.full(n, float(3 * QUARTER_SECONDS), dtype=np.float32)

    h_q1, a_q1 = _score_at(elapsed, ch, ca, Q1)
    h_q2, a_q2 = _score_at(elapsed, ch, ca, Q2)
    h_q3, a_q3 = _score_at(elapsed, ch, ca, Q3)

    q1_home_pts  = np.where(elapsed >= QUARTER_SECONDS,     h_q1, 0.0)
    q1_away_pts  = np.where(elapsed >= QUARTER_SECONDS,     a_q1, 0.0)
    q1_total_pts = q1_home_pts + q1_away_pts

    q2_total_pts = np.where(elapsed >= 2 * QUARTER_SECONDS,
                            (h_q2 - h_q1) + (a_q2 - a_q1), 0.0)
    q3_total_pts = np.where(elapsed >= 3 * QUARTER_SECONDS,
                            (h_q3 - h_q2) + (a_q3 - a_q2), 0.0)

    # ── momentum ─────────────────────────────────────────────────────────────
    h_30s, a_30s = _score_at(elapsed, ch, ca, elapsed - 30.0)
    h_2m,  a_2m  = _score_at(elapsed, ch, ca, elapsed - 120.0)
    h_5m,  a_5m  = _score_at(elapsed, ch, ca, elapsed - 300.0)

    pts_last_30s       = np.maximum(0, (ch - h_30s) + (ca - a_30s))
    pts_last_2min      = np.maximum(0, (ch - h_2m)  + (ca - a_2m))
    pts_last_5min      = np.maximum(0, (ch - h_5m)  + (ca - a_5m))
    home_pts_last_2min = np.maximum(0,  ch - h_2m)
    away_pts_last_2min = np.maximum(0,  ca - a_2m)
    momentum_diff      = home_pts_last_2min - away_pts_last_2min

    # ── team identity & strength (scalar → broadcast) ────────────────────────
    home_team = game_rows[0]["home_team"]
    away_team = game_rows[0]["away_team"]
    h_idx = float(abb_to_idx.get(home_team, 0))
    a_idx = float(abb_to_idx.get(away_team, 0))

    h_str = team_strength.get(home_team, {})
    a_str = team_strength.get(away_team, {})
    has = h_str.get("avg_scored",  110.0)
    haa = h_str.get("avg_allowed", 110.0)
    aas = a_str.get("avg_scored",  110.0)
    aaa = a_str.get("avg_allowed", 110.0)

    # ── context ───────────────────────────────────────────────────────────────
    s_idx = float(SEASON_IDX.get(game_rows[0]["season"], 1))
    try:
        month = float(game_rows[0].get("date", "2024-01-01").split("-")[1])
    except Exception:
        month = 1.0

    ones = np.ones(n, dtype=np.float32)

    # ── stack into matrix ────────────────────────────────────────────────────
    return np.column_stack([
        elapsed, elapsed_min, game_progress, quarter,
        sec_in_quarter, quarter_progress, remaining_sec, is_second_half,
        ch, ca, current_total, score_diff, abs_score_diff, home_pct, is_tied,
        current_pace, home_pace, away_pace,
        q1_total_pts, q2_total_pts, q3_total_pts, q1_home_pts, q1_away_pts,
        pace_vs_avg, pace_delta,
        pts_last_30s, pts_last_2min, pts_last_5min,
        home_pts_last_2min, away_pts_last_2min, momentum_diff,
        ones * h_idx, ones * a_idx,
        ones * has, ones * haa, ones * aas, ones * aaa,
        ones * ((has + aaa + aas + haa) / 2),
        ones * ((has + aaa - aas - haa) / 2),
        ones * s_idx, ones * month,
    ]).astype(np.float32)


# ─────────────────────────────────────────────────────────────────────────────
# B) FEATURE SELECTION
# ─────────────────────────────────────────────────────────────────────────────

def correlation_filter(X, names, threshold=0.95):
    corr = np.corrcoef(X.T)
    var  = X.var(axis=0)
    n    = len(names)
    drop = set()
    for i in range(n):
        if i in drop:
            continue
        for j in range(i + 1, n):
            if j in drop:
                continue
            if abs(corr[i, j]) > threshold:
                drop.add(j if var[i] >= var[j] else i)
    kept = [i for i in range(n) if i not in drop]
    return kept, [names[i] for i in kept]


def importance_filter(X, y, names, threshold_pct=0.01):
    m = XGBRegressor(n_estimators=50, max_depth=4, learning_rate=0.1,
                     subsample=0.8, tree_method="hist",
                     random_state=42, n_jobs=-1)
    m.fit(X, y)
    imps   = m.feature_importances_
    max_i  = imps.max()
    kept   = [i for i, v in enumerate(imps) if v >= max_i * threshold_pct]
    ranked = sorted(zip(names, imps.tolist()), key=lambda x: -x[1])
    return kept, [names[i] for i in kept], ranked


# ─────────────────────────────────────────────────────────────────────────────
# UTILITIES
# ─────────────────────────────────────────────────────────────────────────────

def print_table(headers, rows, col_widths=None):
    if col_widths is None:
        col_widths = [max(len(str(r[i])) for r in [headers] + rows)
                      for i in range(len(headers))]
    sep = "+-".join("-" * (w + 1) for w in col_widths) + "-+"
    hdr = "| ".join(f"{str(headers[i]):<{col_widths[i]}} " for i in range(len(headers))) + "|"
    log("+" + sep)
    log("| " + hdr)
    log("+" + sep)
    for row in rows:
        r = "| ".join(f"{str(row[i]):<{col_widths[i]}} " for i in range(len(headers))) + "|"
        log("| " + r)
    log("+" + sep)


# ─────────────────────────────────────────────────────────────────────────────
# HTML REPORT GENERATOR
# ─────────────────────────────────────────────────────────────────────────────

def generate_html_report(r, out_path):
    """Generates a self-contained HTML performance report with Chart.js graphs."""
    imp  = r["feature_importances"]
    imp_labels = json.dumps([x["feature"] for x in imp])
    imp_values = json.dumps([round(x["gain"] * 100, 3) for x in imp])

    q_labels = json.dumps([x["label"] for x in r["per_quarter"]])
    q_home   = json.dumps([x["home_mae"] for x in r["per_quarter"]])
    q_away   = json.dumps([x["away_mae"] for x in r["per_quarter"]])
    q_n      = json.dumps([x["n_rows"]   for x in r["per_quarter"]])

    h, a = r["home"], r["away"]
    hs = r["hyperparameter_search"]
    fs = r["feature_selection"]

    def fmt_params(p):
        return ", ".join(f"{k}={v}" for k, v in sorted(p.items()))

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>NBA XGBoost Model Report</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
<style>
  :root {{
    --bg: #0f1117; --card: #1a1d27; --border: #2a2d3e;
    --text: #e2e8f0; --muted: #94a3b8; --accent: #3b82f6;
    --green: #22c55e; --orange: #f97316; --purple: #a855f7;
  }}
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{ background: var(--bg); color: var(--text); font-family: 'Segoe UI', system-ui, sans-serif; padding: 24px; }}
  h1 {{ font-size: 1.8rem; font-weight: 700; margin-bottom: 4px; }}
  .subtitle {{ color: var(--muted); font-size: 0.9rem; margin-bottom: 28px; }}
  .grid-2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 20px; }}
  .grid-3 {{ display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; margin-bottom: 20px; }}
  .grid-4 {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 20px; }}
  .card {{ background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px; }}
  .card h2 {{ font-size: 0.75rem; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin-bottom: 10px; }}
  .big-num {{ font-size: 2.2rem; font-weight: 700; line-height: 1; }}
  .big-num.good {{ color: var(--green); }}
  .big-num.warn {{ color: var(--orange); }}
  .big-num.accent {{ color: var(--accent); }}
  .big-num.purple {{ color: var(--purple); }}
  .sub {{ font-size: 0.78rem; color: var(--muted); margin-top: 4px; }}
  .chart-card {{ background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 20px; margin-bottom: 20px; }}
  .chart-card h2 {{ font-size: 1rem; font-weight: 600; margin-bottom: 16px; }}
  .chart-wrap {{ position: relative; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 0.85rem; }}
  th {{ text-align: left; padding: 8px 12px; color: var(--muted); font-weight: 600; font-size: 0.75rem; text-transform: uppercase; border-bottom: 1px solid var(--border); }}
  td {{ padding: 8px 12px; border-bottom: 1px solid var(--border); }}
  tr:last-child td {{ border-bottom: none; }}
  .badge {{ display: inline-block; padding: 2px 8px; border-radius: 99px; font-size: 0.75rem; font-weight: 600; }}
  .badge-blue {{ background: #1e3a5f; color: #60a5fa; }}
  .badge-green {{ background: #14532d; color: #4ade80; }}
  .tag {{ display: inline-block; background: #1e293b; border: 1px solid var(--border); border-radius: 6px; padding: 2px 8px; font-size: 0.75rem; margin: 2px; }}
  section {{ margin-bottom: 28px; }}
  section > h2 {{ font-size: 1.1rem; font-weight: 600; margin-bottom: 14px; color: var(--text); border-left: 3px solid var(--accent); padding-left: 10px; }}
  @media (max-width: 900px) {{ .grid-4 {{ grid-template-columns: 1fr 1fr; }} .grid-3 {{ grid-template-columns: 1fr; }} .grid-2 {{ grid-template-columns: 1fr; }} }}
</style>
</head>
<body>

<h1>NBA XGBoost Score Prediction — Model Report</h1>
<p class="subtitle">Trained {r["trained_at"][:19].replace("T"," ")} UTC &nbsp;·&nbsp;
  {r["n_train_rows"]:,} train rows &nbsp;·&nbsp; {r["n_test_rows"]:,} test rows &nbsp;·&nbsp;
  {r["n_games"]:,} games &nbsp;·&nbsp; Training time: {r["training_time_sec"]:.0f}s</p>

<!-- ── KPI Cards ── -->
<section>
  <h2>Overall Test-Set Performance</h2>
  <div class="grid-4">
    <div class="card">
      <h2>Home MAE</h2>
      <div class="big-num warn">{h["mae"]:.2f} pts</div>
      <div class="sub">Avg absolute error on final home score</div>
    </div>
    <div class="card">
      <h2>Away MAE</h2>
      <div class="big-num warn">{a["mae"]:.2f} pts</div>
      <div class="sub">Avg absolute error on final away score</div>
    </div>
    <div class="card">
      <h2>Home R²</h2>
      <div class="big-num accent">{h["r2"]:.3f}</div>
      <div class="sub">Variance explained (home)</div>
    </div>
    <div class="card">
      <h2>Away R²</h2>
      <div class="big-num accent">{a["r2"]:.3f}</div>
      <div class="sub">Variance explained (away)</div>
    </div>
    <div class="card">
      <h2>Home Within ±5 pts</h2>
      <div class="big-num good">{h["within_5_pct"]:.1f}%</div>
      <div class="sub">Predictions landing within 5 pts</div>
    </div>
    <div class="card">
      <h2>Away Within ±5 pts</h2>
      <div class="big-num good">{a["within_5_pct"]:.1f}%</div>
      <div class="sub">Predictions landing within 5 pts</div>
    </div>
    <div class="card">
      <h2>Home Within ±10 pts</h2>
      <div class="big-num good">{h["within_10_pct"]:.1f}%</div>
      <div class="sub">Predictions landing within 10 pts</div>
    </div>
    <div class="card">
      <h2>Away Within ±10 pts</h2>
      <div class="big-num good">{a["within_10_pct"]:.1f}%</div>
      <div class="sub">Predictions landing within 10 pts</div>
    </div>
  </div>
</section>

<!-- ── Baseline Comparison ── -->
<section>
  <h2>Baseline Comparison (vs. predicting the mean)</h2>
  <div class="grid-4">
    <div class="card">
      <h2>Home Baseline MAE</h2>
      <div class="big-num">{h["baseline_mae"]:.2f} pts</div>
      <div class="sub">Naive mean-prediction error</div>
    </div>
    <div class="card">
      <h2>Away Baseline MAE</h2>
      <div class="big-num">{a["baseline_mae"]:.2f} pts</div>
      <div class="sub">Naive mean-prediction error</div>
    </div>
    <div class="card">
      <h2>Home Improvement</h2>
      <div class="big-num purple">+{h["improvement_pct"]:.1f}%</div>
      <div class="sub">MAE reduction vs. baseline</div>
    </div>
    <div class="card">
      <h2>Away Improvement</h2>
      <div class="big-num purple">+{a["improvement_pct"]:.1f}%</div>
      <div class="sub">MAE reduction vs. baseline</div>
    </div>
  </div>
</section>

<!-- ── RMSE comparison bar ── -->
<section>
  <h2>Home vs Away — Full Metrics</h2>
  <div class="chart-card">
    <h2>MAE / RMSE Comparison</h2>
    <div class="chart-wrap" style="height:220px">
      <canvas id="maermseChart"></canvas>
    </div>
  </div>
</section>

<!-- ── Accuracy by Quarter ── -->
<section>
  <h2>Accuracy by Game Progress</h2>
  <div class="chart-card">
    <h2>MAE per Quarter (Home vs Away)</h2>
    <div class="chart-wrap" style="height:260px">
      <canvas id="quarterChart"></canvas>
    </div>
  </div>
  <div class="chart-card">
    <h2>Sample Counts per Quarter</h2>
    <div class="chart-wrap" style="height:180px">
      <canvas id="quarterCountChart"></canvas>
    </div>
  </div>
</section>

<!-- ── Feature Importance ── -->
<section>
  <h2>Feature Importances (XGBoost Gain, all {len(imp)} selected features)</h2>
  <div class="chart-card">
    <div class="chart-wrap" style="height:{max(300, len(imp) * 28)}px">
      <canvas id="importanceChart"></canvas>
    </div>
  </div>
</section>

<!-- ── Feature Selection ── -->
<section>
  <h2>Feature Selection Pipeline</h2>
  <div class="grid-3">
    <div class="card">
      <h2>Raw Features</h2>
      <div class="big-num accent">{fs["raw"]}</div>
      <div class="sub">41 hand-crafted features</div>
    </div>
    <div class="card">
      <h2>After Correlation Filter</h2>
      <div class="big-num accent">{fs["after_correlation"]}</div>
      <div class="sub">r &gt; 0.95 threshold</div>
    </div>
    <div class="card">
      <h2>After Importance Filter</h2>
      <div class="big-num accent">{fs["after_importance"]}</div>
      <div class="sub">XGB gain ≥ 1% of top feature</div>
    </div>
  </div>
  <div class="card">
    <h2>Selected Features</h2>
    <div style="margin-top:8px">{''.join(f'<span class="tag">{f}</span>' for f in fs["selected"])}</div>
    <div style="margin-top:12px"><span style="color:var(--muted);font-size:0.8rem">Dropped (high correlation): </span>
    {''.join(f'<span class="tag" style="opacity:.5">{f}</span>' for f in fs["removed_corr"])}</div>
  </div>
</section>

<!-- ── Hyperparameter Search ── -->
<section>
  <h2>Hyperparameter Search</h2>
  <div class="grid-2">
    <div class="card">
      <h2>Home Model — Best Params</h2>
      <div class="sub" style="margin-bottom:8px">CV MAE: <strong>{hs["home"]["cv_mae"]:.2f} pts</strong> (GroupKFold-3, {hs["n_iter"]} iterations)</div>
      <table>
        {''.join(f"<tr><td>{k}</td><td><span class='badge badge-blue'>{v}</span></td></tr>" for k, v in sorted(hs["home"]["best_params"].items()))}
      </table>
    </div>
    <div class="card">
      <h2>Away Model — Best Params</h2>
      <div class="sub" style="margin-bottom:8px">CV MAE: <strong>{hs["away"]["cv_mae"]:.2f} pts</strong> (GroupKFold-3, {hs["n_iter"]} iterations)</div>
      <table>
        {''.join(f"<tr><td>{k}</td><td><span class='badge badge-green'>{v}</span></td></tr>" for k, v in sorted(hs["away"]["best_params"].items()))}
      </table>
    </div>
  </div>
</section>

<script>
const chartDefaults = {{
  color: '#94a3b8',
  plugins: {{ legend: {{ labels: {{ color: '#94a3b8' }} }} }},
  scales: {{
    x: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }} }},
    y: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }} }},
  }}
}};

// MAE/RMSE comparison
new Chart(document.getElementById('maermseChart'), {{
  type: 'bar',
  data: {{
    labels: ['MAE', 'RMSE'],
    datasets: [
      {{ label: 'Home', data: [{h["mae"]:.4f}, {h["rmse"]:.4f}], backgroundColor: '#3b82f6', borderRadius: 6 }},
      {{ label: 'Away', data: [{a["mae"]:.4f}, {a["rmse"]:.4f}], backgroundColor: '#a855f7', borderRadius: 6 }},
    ]
  }},
  options: {{
    ...chartDefaults,
    responsive: true, maintainAspectRatio: false,
    plugins: {{ legend: {{ labels: {{ color: '#94a3b8' }} }} }},
    scales: {{
      x: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }} }},
      y: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }}, title: {{ display: true, text: 'Points', color: '#94a3b8' }} }},
    }}
  }}
}});

// Per-quarter MAE
new Chart(document.getElementById('quarterChart'), {{
  type: 'bar',
  data: {{
    labels: {q_labels},
    datasets: [
      {{ label: 'Home MAE', data: {q_home}, backgroundColor: '#3b82f6', borderRadius: 6 }},
      {{ label: 'Away MAE', data: {q_away}, backgroundColor: '#a855f7', borderRadius: 6 }},
    ]
  }},
  options: {{
    responsive: true, maintainAspectRatio: false,
    plugins: {{ legend: {{ labels: {{ color: '#94a3b8' }} }} }},
    scales: {{
      x: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }} }},
      y: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }},
            title: {{ display: true, text: 'MAE (pts)', color: '#94a3b8' }} }},
    }}
  }}
}});

// Quarter sample counts
new Chart(document.getElementById('quarterCountChart'), {{
  type: 'bar',
  data: {{
    labels: {q_labels},
    datasets: [{{ label: 'Test rows', data: {q_n}, backgroundColor: '#22c55e', borderRadius: 6 }}]
  }},
  options: {{
    responsive: true, maintainAspectRatio: false,
    plugins: {{ legend: {{ labels: {{ color: '#94a3b8' }} }} }},
    scales: {{
      x: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }} }},
      y: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }} }},
    }}
  }}
}});

// Feature importance (horizontal bar)
new Chart(document.getElementById('importanceChart'), {{
  type: 'bar',
  data: {{
    labels: {imp_labels},
    datasets: [{{ label: 'Gain (%)', data: {imp_values}, backgroundColor: '#f97316', borderRadius: 4 }}]
  }},
  options: {{
    indexAxis: 'y',
    responsive: true, maintainAspectRatio: false,
    plugins: {{ legend: {{ labels: {{ color: '#94a3b8' }} }} }},
    scales: {{
      x: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }},
            title: {{ display: true, text: 'Gain (%)', color: '#94a3b8' }} }},
      y: {{ ticks: {{ color: '#94a3b8', font: {{ size: 11 }} }}, grid: {{ color: '#2a2d3e' }} }},
    }}
  }}
}});
</script>
</body>
</html>"""
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)


# ─────────────────────────────────────────────────────────────────────────────
# MAIN
# ─────────────────────────────────────────────────────────────────────────────

def main():
    t0 = time.time()

    # ── Load data ─────────────────────────────────────────────────────────────
    log(f"[1/6] Loading {SNAPSHOTS_FILE} ...")
    if not os.path.exists(SNAPSHOTS_FILE):
        sys.exit(f"ERROR: {SNAPSHOTS_FILE} not found.")
    with open(SNAPSHOTS_FILE) as f:
        snapshots = json.load(f)
    all_rows = snapshots["rows"]
    log(f"      {len(all_rows):,} rows loaded  ({time.time()-t0:.1f}s)")

    if not os.path.exists(ENCODER_FILE):
        sys.exit(f"ERROR: {ENCODER_FILE} not found.")
    with open(ENCODER_FILE) as f:
        encoder = json.load(f)
    abb_to_idx = encoder["ABB_TO_IDX"]

    # ── Build per-game index ──────────────────────────────────────────────────
    log(f"[2/6] Building per-game index ...")
    game_rows_by_id: dict = {}
    for r in all_rows:
        game_rows_by_id.setdefault(r["game_id"], []).append(r)
    for gid in game_rows_by_id:
        game_rows_by_id[gid].sort(key=lambda r: r["elapsed_sec"])
    n_games = len(game_rows_by_id)
    log(f"      {n_games:,} unique games")

    # ── Team strength ─────────────────────────────────────────────────────────
    log(f"[3/6] Computing team strength ...")
    scored, allowed, counts = {}, {}, {}
    seen_games = set()
    for r in all_rows:
        gid = r["game_id"]
        if gid in seen_games:
            continue
        seen_games.add(gid)
        for team, pts_f, pts_a in [
            (r["home_team"], r["label_home"], r["label_away"]),
            (r["away_team"], r["label_away"], r["label_home"]),
        ]:
            scored[team]  = scored.get(team, 0.0)  + pts_f
            allowed[team] = allowed.get(team, 0.0) + pts_a
            counts[team]  = counts.get(team, 0)    + 1

    team_strength = {
        t: {"avg_scored":  scored[t]  / counts[t],
            "avg_allowed": allowed[t] / counts[t]}
        for t in counts
    }
    log(f"      {len(team_strength)} teams")

    # ── Vectorised feature generation ─────────────────────────────────────────
    log(f"[4/6] Generating features (vectorised, game-by-game) ...")
    feat_blocks = []
    label_home_list = []
    label_away_list = []
    game_id_list    = []

    t_feat = time.time()
    for i, (gid, g_rows) in enumerate(game_rows_by_id.items()):
        block = compute_game_features(g_rows, abb_to_idx, team_strength)
        feat_blocks.append(block)
        label_home_list.extend(r["label_home"] for r in g_rows)
        label_away_list.extend(r["label_away"] for r in g_rows)
        game_id_list.extend(gid for _ in g_rows)

        if (i + 1) % 500 == 0:
            elapsed_feat = time.time() - t_feat
            eta = elapsed_feat / (i + 1) * (n_games - i - 1)
            log(f"      {i+1:,}/{n_games:,} games  "
                f"({elapsed_feat:.0f}s elapsed, ~{eta:.0f}s remaining)")

    X = np.vstack(feat_blocks)
    y_home = np.array(label_home_list, dtype=np.float32)
    y_away = np.array(label_away_list, dtype=np.float32)
    game_ids_arr = np.array(game_id_list)

    log(f"      Feature matrix: {X.shape}  ({time.time()-t_feat:.1f}s)")

    # ── Feature selection ──────────────────────────────────────────────────────
    log(f"\n[5/6] Feature selection ...")

    kept_c, names_c = correlation_filter(X, FEATURE_NAMES)
    X_c = X[:, kept_c]
    removed_corr = sorted(set(FEATURE_NAMES) - set(names_c))
    log(f"      After correlation filter: {len(names_c)} features")
    log(f"      Removed (high correlation): {removed_corr}")

    log(f"      Fitting baseline XGB for importance (subsample 100k rows) ...")
    rng_imp = np.random.default_rng(0)
    imp_idx = rng_imp.choice(len(X_c), size=min(100_000, len(X_c)), replace=False)
    kept_i, names_i, ranked = importance_filter(X_c[imp_idx], y_home[imp_idx], names_c)
    X_sel = X_c[:, kept_i]
    log(f"      After importance filter:  {len(names_i)} features")
    log(f"      Selected: {names_i}")

    # ── Train / test split (game-level 80/20) ─────────────────────────────────
    all_game_ids = list(set(game_ids_arr.tolist()))
    rng = np.random.default_rng(42)
    rng.shuffle(all_game_ids)
    split      = int(len(all_game_ids) * 0.8)
    train_set  = set(all_game_ids[:split])

    train_mask = np.array([g in train_set for g in game_ids_arr])
    test_mask  = ~train_mask
    X_tr, X_te   = X_sel[train_mask], X_sel[test_mask]
    yh_tr, yh_te = y_home[train_mask], y_home[test_mask]
    ya_tr, ya_te = y_away[train_mask], y_away[test_mask]
    g_tr         = game_ids_arr[train_mask]
    log(f"\n      Train: {X_tr.shape[0]:,} rows  |  Test: {X_te.shape[0]:,} rows")

    # ── RandomizedSearchCV ─────────────────────────────────────────────────────
    log(f"\n[6/6] RandomizedSearchCV (40 iter, GroupKFold(3), n_jobs=-1 parallel) ...")
    param_dist = {
        "n_estimators":     [100, 150, 200],      # capped at 200 (removes slow 300-tree fits)
        "max_depth":        [4, 5, 6],
        "learning_rate":    [0.03, 0.05, 0.1],
        "subsample":        [0.7, 0.8, 0.9],
        "colsample_bytree": [0.7, 0.8, 1.0],
        "min_child_weight": [3, 5, 10],
        "gamma":            [0, 0.1, 0.3],
    }
    # n_splits=3 + n_iter=40 → 120 fits/model (vs 300 for n_splits=5 + n_iter=60)
    # n_jobs=-1 on XGBRegressor uses all CPU threads per fit (works on Windows).
    # n_jobs=1 on SearchCV avoids joblib multiprocessing (_posixsubprocess unavailable in Git Bash).
    gkf  = GroupKFold(n_splits=3)
    base = XGBRegressor(tree_method="hist", random_state=42, n_jobs=-1)

    def run_search(y_tr, label):
        log(f"\n      [{label}] Starting RandomizedSearchCV (40 iter × 3 folds, XGB n_jobs=-1) ...")
        t_s = time.time()
        srch = RandomizedSearchCV(
            base, param_dist, n_iter=40,
            scoring="neg_mean_absolute_error",
            cv=gkf, random_state=42, n_jobs=1, verbose=1, refit=True,
        )
        srch.fit(X_tr, y_tr, groups=g_tr)
        cv_mae = -srch.best_score_
        log(f"      [{label}] Done in {time.time()-t_s:.0f}s")
        log(f"      [{label}] Best CV MAE: {cv_mae:.2f} pts")
        log(f"      [{label}] Best params: {srch.best_params_}")
        return srch.best_estimator_, srch.best_params_, cv_mae

    model_home, params_home, cv_mae_home = run_search(yh_tr, "Home")
    model_away, params_away, cv_mae_away = run_search(ya_tr, "Away")

    # ── Evaluation ─────────────────────────────────────────────────────────────
    ph = model_home.predict(X_te)
    pa = model_away.predict(X_te)

    def eval_model(y_true, y_pred):
        mae  = mean_absolute_error(y_true, y_pred)
        rmse = math.sqrt(mean_squared_error(y_true, y_pred))
        r2   = r2_score(y_true, y_pred)
        w5   = (np.abs(y_true - y_pred) <= 5).mean() * 100
        w10  = (np.abs(y_true - y_pred) <= 10).mean() * 100
        base = mean_absolute_error(y_true, np.full_like(y_pred, y_true.mean()))
        return dict(mae=mae, rmse=rmse, r2=r2, w5=w5, w10=w10,
                    baseline=base, improvement=(base - mae) / base * 100)

    sh = eval_model(yh_te, ph)
    sa = eval_model(ya_te, pa)

    gp_col = names_i.index("game_progress") if "game_progress" in names_i \
             else names_i.index("elapsed_sec") if "elapsed_sec" in names_i else 0
    gp_test = X_te[:, gp_col]
    if "elapsed_sec" in names_i and "game_progress" not in names_i:
        gp_test = gp_test / GAME_SECONDS

    buckets = [(0.0, 0.25, "Q1 (0-25%)"), (0.25, 0.50, "Q2 (25-50%)"),
               (0.50, 0.75, "Q3 (50-75%)"), (0.75, 1.01, "Q4 (75-100%)")]
    bucket_rows = []
    bucket_stats = []
    for lo, hi, lbl in buckets:
        mask = (gp_test >= lo) & (gp_test < hi)
        if mask.sum() == 0:
            continue
        h_mae = mean_absolute_error(yh_te[mask], ph[mask])
        a_mae = mean_absolute_error(ya_te[mask], pa[mask])
        bucket_rows.append([lbl, f"{h_mae:.1f} pts", f"{a_mae:.1f} pts", f"{mask.sum():,}"])
        bucket_stats.append({"label": lbl, "home_mae": round(h_mae, 4),
                              "away_mae": round(a_mae, 4), "n_rows": int(mask.sum())})

    total_time = time.time() - t0

    # ── Print report ───────────────────────────────────────────────────────────
    log("\n" + "=" * 60)
    log("  MODEL PERFORMANCE REPORT")
    log("=" * 60)

    log(f"\nFEATURE SELECTION")
    log(f"  Raw features:          {N_FEATURES_RAW}")
    log(f"  After correlation:     {len(names_c)}")
    log(f"  After importance:      {len(names_i)}")
    log(f"  Selected features:     {names_i}")

    log(f"\n  Feature Importance (top 10):")
    print_table(["Feature", "Gain"],
                [[n, f"{v:.4f}"] for n, v in ranked[:10]],
                col_widths=[26, 9])

    log(f"\nGRID SEARCH (Home Model)")
    log(f"  Combinations tested:   40")
    log(f"  Best params:           {params_home}")
    log(f"  Best CV MAE:           {cv_mae_home:.2f} pts")

    log(f"\nGRID SEARCH (Away Model)")
    log(f"  Best params:           {params_away}")
    log(f"  Best CV MAE:           {cv_mae_away:.2f} pts")

    log(f"\nHOLD-OUT TEST SET EVALUATION")
    for s, label in [(sh, "Home"), (sa, "Away")]:
        log(f"\n  {label} Score Model:")
        log(f"    MAE:                 {s['mae']:.2f} pts")
        log(f"    RMSE:                {s['rmse']:.2f} pts")
        log(f"    R2:{s['r2']:.3f}")
        log(f"    Within 5 pts:        {s['w5']:.1f}%")
        log(f"    Within 10 pts:       {s['w10']:.1f}%")

    log(f"\n  ACCURACY BY GAME PROGRESS BUCKET:")
    print_table(["Progress", "Home MAE", "Away MAE", "N rows"],
                bucket_rows, col_widths=[18, 10, 10, 9])

    log(f"\n  BASELINE COMPARISON (predicting mean):")
    log(f"    Home MAE baseline:   {sh['baseline']:.1f} pts")
    log(f"    Away MAE baseline:   {sa['baseline']:.1f} pts")
    log(f"    Model improvement:   +{sh['improvement']:.1f}% / +{sa['improvement']:.1f}%")
    log("=" * 60)
    log(f"\nTotal training time: {total_time:.0f}s  ({total_time/60:.1f} min)")

    # ── Save models ────────────────────────────────────────────────────────────
    log("\nSaving models ...")
    model_home.save_model(HOME_MODEL)
    model_away.save_model(AWAY_MODEL)
    log(f"  Saved: {HOME_MODEL}")
    log(f"  Saved: {AWAY_MODEL}")

    trained_at = datetime.now(timezone.utc).isoformat()

    metadata = {
        "base_score_home": float(round(float(yh_tr.mean()), 4)),
        "base_score_away": float(round(float(ya_tr.mean()), 4)),
        "features":        names_i,
        "n_features":      len(names_i),
        "home_mae":        round(sh["mae"], 4),
        "away_mae":        round(sa["mae"], 4),
        "home_rmse":       round(sh["rmse"], 4),
        "away_rmse":       round(sa["rmse"], 4),
        "home_r2":         round(sh["r2"], 4),
        "away_r2":         round(sa["r2"], 4),
        "trained_at":      trained_at,
        "n_train_rows":    int(X_tr.shape[0]),
        "n_test_rows":     int(X_te.shape[0]),
    }
    with open(METADATA_FILE, "w") as f:
        json.dump(metadata, f, indent=2)
    log(f"  Saved: {METADATA_FILE}")

    # ── Save full report JSON ──────────────────────────────────────────────────
    full_report = {
        "trained_at":       trained_at,
        "training_time_sec": round(total_time, 1),
        "n_train_rows":     int(X_tr.shape[0]),
        "n_test_rows":      int(X_te.shape[0]),
        "n_games":          n_games,
        "feature_selection": {
            "raw":              N_FEATURES_RAW,
            "after_correlation": len(names_c),
            "after_importance":  len(names_i),
            "selected":          names_i,
            "removed_corr":      removed_corr,
        },
        "feature_importances": [{"feature": n, "gain": round(v, 6)} for n, v in ranked],
        "hyperparameter_search": {
            "n_iter": 40,
            "cv_folds": 3,
            "home": {"best_params": params_home, "cv_mae": round(cv_mae_home, 4)},
            "away": {"best_params": params_away, "cv_mae": round(cv_mae_away, 4)},
        },
        "home": {
            "mae":         round(sh["mae"], 4),
            "rmse":        round(sh["rmse"], 4),
            "r2":          round(sh["r2"], 4),
            "within_5_pct":  round(sh["w5"], 2),
            "within_10_pct": round(sh["w10"], 2),
            "baseline_mae":  round(sh["baseline"], 4),
            "improvement_pct": round(sh["improvement"], 2),
        },
        "away": {
            "mae":         round(sa["mae"], 4),
            "rmse":        round(sa["rmse"], 4),
            "r2":          round(sa["r2"], 4),
            "within_5_pct":  round(sa["w5"], 2),
            "within_10_pct": round(sa["w10"], 2),
            "baseline_mae":  round(sa["baseline"], 4),
            "improvement_pct": round(sa["improvement"], 2),
        },
        "per_quarter": bucket_stats,
        "base_score_home": float(round(float(yh_tr.mean()), 4)),
        "base_score_away": float(round(float(ya_tr.mean()), 4)),
    }
    FULL_REPORT_FILE = os.path.join(DATA_DIR, "model_full_report.json")
    with open(FULL_REPORT_FILE, "w") as f:
        json.dump(full_report, f, indent=2)
    log(f"  Saved: {FULL_REPORT_FILE}")

    # ── Generate HTML report ───────────────────────────────────────────────────
    html_path = os.path.join(DATA_DIR, "model_report.html")
    generate_html_report(full_report, html_path)
    log(f"  Saved: {html_path}")
    log("\nDone!")


if __name__ == "__main__":
    main()
