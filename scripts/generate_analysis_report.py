"""
NBA XGBoost — Detailed Analysis Report Generator
=================================================
Loads the already-trained xgb_home.json / xgb_away.json models,
runs predictions on ALL 349k training snapshots, then computes
and charts metrics broken down by:
  1. Minute-by-minute  (elapsed_sec / 60, buckets 1-48)
  2. Snapshot index    (1st, 2nd, …, N-th snapshot within each game)
  3. Quarter           (Q1 / Q2 / Q3 / Q4)

Output: public/data/analysis_report.html
"""

import json, math, os, time
import numpy as np

class _NpEncoder(json.JSONEncoder):
    def default(self, obj):
        if isinstance(obj, np.integer): return int(obj)
        if isinstance(obj, np.floating): return float(obj)
        if isinstance(obj, np.ndarray): return obj.tolist()
        return super().default(obj)
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from xgboost import XGBRegressor

BASE_DIR       = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR       = os.path.join(BASE_DIR, "public", "data")
SNAPSHOTS_FILE = os.path.join(DATA_DIR, "training_snapshots.json")
ENCODER_FILE   = os.path.join(DATA_DIR, "team_encoder.json")
METADATA_FILE  = os.path.join(DATA_DIR, "model_metadata.json")
HOME_MODEL     = os.path.join(DATA_DIR, "xgb_home.json")
AWAY_MODEL     = os.path.join(DATA_DIR, "xgb_away.json")
OUT_HTML       = os.path.join(DATA_DIR, "analysis_report.html")

LEAGUE_AVG_PACE = 220.0
QUARTER_SECONDS = 720
GAME_SECONDS    = 2880
SEASON_IDX      = {"2022-23": 0, "2023-24": 1, "2024-25": 2}

def log(msg): print(msg, flush=True)

# ─────────────────────────────────────────────────────────────────────────────
# Feature engineering (mirrors train_xgboost.py vectorised approach)
# ─────────────────────────────────────────────────────────────────────────────

def _score_at(elapsed_sorted, ch, ca, t_arr):
    t_clip = np.maximum(0.0, t_arr)
    idx = np.searchsorted(elapsed_sorted, t_clip, side="right") - 1
    valid = idx >= 0
    idx_safe = np.where(valid, idx, 0)
    h = np.where(valid, ch[idx_safe], 0.0)
    a = np.where(valid, ca[idx_safe], 0.0)
    return h, a


def compute_game_features(game_rows, abb_to_idx, team_strength, feature_names):
    n = len(game_rows)
    elapsed = np.array([r["elapsed_sec"]  for r in game_rows], dtype=np.float32)
    ch      = np.array([r["current_home"] for r in game_rows], dtype=np.float32)
    ca      = np.array([r["current_away"] for r in game_rows], dtype=np.float32)

    game_progress    = elapsed / GAME_SECONDS
    elapsed_min      = elapsed / 60.0
    quarter          = np.minimum(4, (elapsed / QUARTER_SECONDS).astype(np.int32) + 1).astype(np.float32)
    sec_in_quarter   = elapsed % QUARTER_SECONDS
    quarter_progress = sec_in_quarter / QUARTER_SECONDS
    remaining_sec    = GAME_SECONDS - elapsed
    is_second_half   = (elapsed > GAME_SECONDS / 2.0).astype(np.float32)

    current_total  = ch + ca
    score_diff     = ch - ca
    abs_score_diff = np.abs(score_diff)
    home_pct       = np.where(current_total > 0, ch / current_total, 0.5)
    is_tied        = (score_diff == 0.0).astype(np.float32)

    current_pace = np.where(game_progress > 0, current_total / game_progress, LEAGUE_AVG_PACE)
    home_pace    = np.where(game_progress > 0, ch / game_progress,            LEAGUE_AVG_PACE / 2)
    away_pace    = np.where(game_progress > 0, ca / game_progress,            LEAGUE_AVG_PACE / 2)
    pace_vs_avg  = current_pace - LEAGUE_AVG_PACE

    h_3m, a_3m = _score_at(elapsed, ch, ca, elapsed - 360.0)
    h_6m, a_6m = _score_at(elapsed, ch, ca, elapsed - 720.0)
    total_3m_ago = h_3m + a_3m
    total_6m_ago = h_6m + a_6m
    pace_delta   = np.maximum(0, current_total - total_3m_ago) \
                 - np.maximum(0, total_3m_ago - total_6m_ago)

    Q1 = np.full(n, float(QUARTER_SECONDS),     dtype=np.float32)
    Q2 = np.full(n, float(2 * QUARTER_SECONDS), dtype=np.float32)
    Q3 = np.full(n, float(3 * QUARTER_SECONDS), dtype=np.float32)

    h_q1, a_q1 = _score_at(elapsed, ch, ca, Q1)
    h_q2, a_q2 = _score_at(elapsed, ch, ca, Q2)
    h_q3, a_q3 = _score_at(elapsed, ch, ca, Q3)

    q1_home_pts  = np.where(elapsed >= QUARTER_SECONDS,     h_q1, 0.0)
    q1_away_pts  = np.where(elapsed >= QUARTER_SECONDS,     a_q1, 0.0)
    q1_total_pts = q1_home_pts + q1_away_pts
    q2_total_pts = np.where(elapsed >= 2 * QUARTER_SECONDS, (h_q2 - h_q1) + (a_q2 - a_q1), 0.0)
    q3_total_pts = np.where(elapsed >= 3 * QUARTER_SECONDS, (h_q3 - h_q2) + (a_q3 - a_q2), 0.0)

    h_30s, a_30s = _score_at(elapsed, ch, ca, elapsed - 30.0)
    h_2m,  a_2m  = _score_at(elapsed, ch, ca, elapsed - 120.0)
    h_5m,  a_5m  = _score_at(elapsed, ch, ca, elapsed - 300.0)

    pts_last_30s       = np.maximum(0, (ch - h_30s) + (ca - a_30s))
    pts_last_2min      = np.maximum(0, (ch - h_2m)  + (ca - a_2m))
    pts_last_5min      = np.maximum(0, (ch - h_5m)  + (ca - a_5m))
    home_pts_last_2min = np.maximum(0,  ch - h_2m)
    away_pts_last_2min = np.maximum(0,  ca - a_2m)
    momentum_diff      = home_pts_last_2min - away_pts_last_2min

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

    s_idx = float(SEASON_IDX.get(game_rows[0]["season"], 1))
    try:
        month = float(game_rows[0].get("date", "2024-01-01").split("-")[1])
    except Exception:
        month = 1.0

    ones = np.ones(n, dtype=np.float32)

    all_features = {
        "elapsed_sec":        elapsed,
        "elapsed_min":        elapsed_min,
        "game_progress":      game_progress,
        "quarter":            quarter,
        "sec_in_quarter":     sec_in_quarter,
        "quarter_progress":   quarter_progress,
        "remaining_sec":      remaining_sec,
        "is_second_half":     is_second_half,
        "current_home":       ch,
        "current_away":       ca,
        "current_total":      current_total,
        "score_diff":         score_diff,
        "abs_score_diff":     abs_score_diff,
        "home_pct":           home_pct,
        "is_tied":            is_tied,
        "current_pace":       current_pace,
        "home_pace":          home_pace,
        "away_pace":          away_pace,
        "q1_total_pts":       q1_total_pts,
        "q2_total_pts":       q2_total_pts,
        "q3_total_pts":       q3_total_pts,
        "q1_home_pts":        q1_home_pts,
        "q1_away_pts":        q1_away_pts,
        "pace_vs_avg":        pace_vs_avg,
        "pace_delta":         pace_delta,
        "pts_last_30s":       pts_last_30s,
        "pts_last_2min":      pts_last_2min,
        "pts_last_5min":      pts_last_5min,
        "home_pts_last_2min": home_pts_last_2min,
        "away_pts_last_2min": away_pts_last_2min,
        "momentum_diff":      momentum_diff,
        "home_team_idx":      ones * h_idx,
        "away_team_idx":      ones * a_idx,
        "home_avg_scored":    ones * has,
        "home_avg_allowed":   ones * haa,
        "away_avg_scored":    ones * aas,
        "away_avg_allowed":   ones * aaa,
        "expected_total":     ones * ((has + aaa + aas + haa) / 2),
        "expected_diff":      ones * ((has + aaa - aas - haa) / 2),
        "season_idx":         ones * s_idx,
        "month":              ones * month,
    }

    # Return only the selected features in the correct order
    cols = [all_features[f] for f in feature_names]
    return np.column_stack(cols).astype(np.float32)


# ─────────────────────────────────────────────────────────────────────────────
# Metric helpers
# ─────────────────────────────────────────────────────────────────────────────

def bucket_metrics(y_true_h, y_pred_h, y_true_a, y_pred_a, keys, key_arr, min_n=30):
    """Compute per-bucket metrics. Returns list of dicts sorted by key."""
    results = {}
    for k in np.unique(key_arr):
        mask = key_arr == k
        if mask.sum() < min_n:
            continue
        yh_t, yh_p = y_true_h[mask], y_pred_h[mask]
        ya_t, ya_p = y_true_a[mask], y_pred_a[mask]
        n = int(mask.sum())
        results[k] = {
            "key":         k.item() if hasattr(k, "item") else k,
            "n":           n,
            "home_mae":    float(round(mean_absolute_error(yh_t, yh_p), 4)),
            "away_mae":    float(round(mean_absolute_error(ya_t, ya_p), 4)),
            "home_rmse":   float(round(math.sqrt(mean_squared_error(yh_t, yh_p)), 4)),
            "away_rmse":   float(round(math.sqrt(mean_squared_error(ya_t, ya_p)), 4)),
            "home_r2":     float(round(r2_score(yh_t, yh_p), 4)),
            "away_r2":     float(round(r2_score(ya_t, ya_p), 4)),
            "home_w5":     float(round((np.abs(yh_t - yh_p) <= 5).mean() * 100, 2)),
            "away_w5":     float(round((np.abs(ya_t - ya_p) <= 5).mean() * 100, 2)),
            "home_w10":    float(round((np.abs(yh_t - yh_p) <= 10).mean() * 100, 2)),
            "away_w10":    float(round((np.abs(ya_t - ya_p) <= 10).mean() * 100, 2)),
        }
    return sorted(results.values(), key=lambda x: x["key"])


# ─────────────────────────────────────────────────────────────────────────────
# HTML generation
# ─────────────────────────────────────────────────────────────────────────────

def js_arr(lst, field):
    return json.dumps([round(x[field], 4) for x in lst])

def js_labels(lst, field):
    return json.dumps([str(x[field]) for x in lst])

def js_n(lst):
    return json.dumps([x["n"] for x in lst])


def generate_html(minute_data, snapshot_data, quarter_data, meta, out_path):
    trained_at = meta.get("trained_at", "unknown")[:19].replace("T", " ")
    n_tr = meta.get("n_train_rows", 0)
    n_te = meta.get("n_test_rows", 0)

    # Overall metrics from metadata
    overall_home_mae  = meta["home_mae"]
    overall_away_mae  = meta["away_mae"]
    overall_home_rmse = meta["home_rmse"]
    overall_away_rmse = meta["away_rmse"]
    overall_home_r2   = meta["home_r2"]
    overall_away_r2   = meta["away_r2"]

    # Quarter labels/data
    q_labels  = json.dumps([x["key"] for x in quarter_data])
    q_n       = js_n(quarter_data)

    # Minute labels/data
    m_labels  = js_labels(minute_data, "key")
    m_n       = js_n(minute_data)

    # Snapshot labels/data
    s_labels  = js_labels(snapshot_data, "key")
    s_n       = js_n(snapshot_data)

    def chart_section(chart_id_prefix, data, x_label, title_prefix, show_r2=True, height=300):
        labels = js_labels(data, "key")
        hm = js_arr(data, "home_mae"); am = js_arr(data, "away_mae")
        hr = js_arr(data, "home_rmse"); ar = js_arr(data, "away_rmse")
        h2 = js_arr(data, "home_r2");  a2 = js_arr(data, "away_r2")
        hw5= js_arr(data, "home_w5");  aw5= js_arr(data, "away_w5")
        hw10=js_arr(data, "home_w10"); aw10=js_arr(data, "away_w10")
        n   = js_n(data)

        r2_section = ""
        if show_r2:
            r2_section = f"""
        <div class="chart-card">
          <h2>{title_prefix} — R² (Variance Explained)</h2>
          <div class="chart-wrap" style="height:{height}px"><canvas id="{chart_id_prefix}_r2"></canvas></div>
        </div>"""

        return f"""
        <div class="chart-card">
          <h2>{title_prefix} — MAE (Mean Absolute Error)</h2>
          <div class="chart-wrap" style="height:{height}px"><canvas id="{chart_id_prefix}_mae"></canvas></div>
        </div>
        <div class="chart-card">
          <h2>{title_prefix} — RMSE</h2>
          <div class="chart-wrap" style="height:{height}px"><canvas id="{chart_id_prefix}_rmse"></canvas></div>
        </div>
        {r2_section}
        <div class="chart-card">
          <h2>{title_prefix} — Within ±5 pts (%)</h2>
          <div class="chart-wrap" style="height:{height}px"><canvas id="{chart_id_prefix}_w5"></canvas></div>
        </div>
        <div class="chart-card">
          <h2>{title_prefix} — Within ±10 pts (%)</h2>
          <div class="chart-wrap" style="height:{height}px"><canvas id="{chart_id_prefix}_w10"></canvas></div>
        </div>
        <div class="chart-card">
          <h2>{title_prefix} — Sample Count</h2>
          <div class="chart-wrap" style="height:{height - 40}px"><canvas id="{chart_id_prefix}_n"></canvas></div>
        </div>
        <script>
        (function(){{
          const labels_{chart_id_prefix} = {labels};
          const hm_{chart_id_prefix} = {hm}; const am_{chart_id_prefix} = {am};
          const hr_{chart_id_prefix} = {hr}; const ar_{chart_id_prefix} = {ar};
          const h2_{chart_id_prefix} = {h2}; const a2_{chart_id_prefix} = {a2};
          const hw5_{chart_id_prefix}= {hw5}; const aw5_{chart_id_prefix}= {aw5};
          const hw10_{chart_id_prefix}={hw10}; const aw10_{chart_id_prefix}={aw10};
          const n_{chart_id_prefix}  = {n};
          const xl = {{ title: {{ display: true, text: '{x_label}', color: '#94a3b8' }} }};
          const yl_pts = {{ title: {{ display: true, text: 'Points', color: '#94a3b8' }} }};
          const yl_pct = {{ title: {{ display: true, text: '%', color: '#94a3b8' }} }};

          function mkChart(id, datasets, yExtra={{}}) {{
            new Chart(document.getElementById(id), {{
              type: 'line',
              data: {{ labels: labels_{chart_id_prefix}, datasets }},
              options: {{
                responsive: true, maintainAspectRatio: false,
                animation: false,
                plugins: {{ legend: {{ labels: {{ color: '#94a3b8' }} }} }},
                scales: {{
                  x: {{ ticks: {{ color: '#94a3b8', maxTicksLimit: 20 }}, grid: {{ color: '#2a2d3e' }}, ...xl }},
                  y: {{ ticks: {{ color: '#94a3b8' }}, grid: {{ color: '#2a2d3e' }}, ...yExtra }},
                }}
              }}
            }});
          }}

          mkChart('{chart_id_prefix}_mae',
            [{{ label:'Home MAE', data:hm_{chart_id_prefix}, borderColor:'#3b82f6', backgroundColor:'#3b82f620', fill:true, tension:.3, pointRadius:2 }},
             {{ label:'Away MAE', data:am_{chart_id_prefix}, borderColor:'#a855f7', backgroundColor:'#a855f720', fill:true, tension:.3, pointRadius:2 }}],
            yl_pts);
          mkChart('{chart_id_prefix}_rmse',
            [{{ label:'Home RMSE', data:hr_{chart_id_prefix}, borderColor:'#3b82f6', backgroundColor:'#3b82f620', fill:true, tension:.3, pointRadius:2 }},
             {{ label:'Away RMSE', data:ar_{chart_id_prefix}, borderColor:'#a855f7', backgroundColor:'#a855f720', fill:true, tension:.3, pointRadius:2 }}],
            yl_pts);
          {"" if not show_r2 else f"""mkChart('{chart_id_prefix}_r2',
            [{{ label:'Home R²', data:h2_{chart_id_prefix}, borderColor:'#22c55e', backgroundColor:'#22c55e20', fill:true, tension:.3, pointRadius:2 }},
             {{ label:'Away R²', data:a2_{chart_id_prefix}, borderColor:'#f97316', backgroundColor:'#f9731620', fill:true, tension:.3, pointRadius:2 }}],
            yl_pct);"""}
          mkChart('{chart_id_prefix}_w5',
            [{{ label:'Home ±5', data:hw5_{chart_id_prefix}, borderColor:'#22c55e', backgroundColor:'#22c55e20', fill:true, tension:.3, pointRadius:2 }},
             {{ label:'Away ±5', data:aw5_{chart_id_prefix}, borderColor:'#f97316', backgroundColor:'#f9731620', fill:true, tension:.3, pointRadius:2 }}],
            yl_pct);
          mkChart('{chart_id_prefix}_w10',
            [{{ label:'Home ±10', data:hw10_{chart_id_prefix}, borderColor:'#22c55e', backgroundColor:'#22c55e20', fill:true, tension:.3, pointRadius:2 }},
             {{ label:'Away ±10', data:aw10_{chart_id_prefix}, borderColor:'#f97316', backgroundColor:'#f9731620', fill:true, tension:.3, pointRadius:2 }}],
            yl_pct);
          new Chart(document.getElementById('{chart_id_prefix}_n'), {{
            type: 'bar',
            data: {{ labels: labels_{chart_id_prefix}, datasets: [{{ label:'Snapshots', data:n_{chart_id_prefix}, backgroundColor:'#475569', borderRadius:3 }}] }},
            options: {{ responsive:true, maintainAspectRatio:false, animation:false,
              plugins:{{ legend:{{ labels:{{ color:'#94a3b8' }} }} }},
              scales:{{
                x:{{ ticks:{{ color:'#94a3b8', maxTicksLimit:20 }}, grid:{{ color:'#2a2d3e' }}, ...xl }},
                y:{{ ticks:{{ color:'#94a3b8' }}, grid:{{ color:'#2a2d3e' }} }},
              }}
            }}
          }});
        }})();
        </script>
"""

    quarter_html = chart_section("qt", quarter_data, "Quarter", "By Quarter", show_r2=False, height=260)
    minute_html  = chart_section("mn", minute_data,  "Minute",  "By Minute",  show_r2=True,  height=300)
    snapshot_html= chart_section("sn", snapshot_data,"Snapshot #","By Snapshot Index", show_r2=True, height=300)

    # Quarter summary table
    q_table_rows = ""
    for q in quarter_data:
        q_table_rows += f"""<tr>
          <td><strong>{q["key"]}</strong></td>
          <td>{q["home_mae"]:.2f}</td><td>{q["away_mae"]:.2f}</td>
          <td>{q["home_rmse"]:.2f}</td><td>{q["away_rmse"]:.2f}</td>
          <td>{q["home_w5"]:.1f}%</td><td>{q["away_w5"]:.1f}%</td>
          <td>{q["home_w10"]:.1f}%</td><td>{q["away_w10"]:.1f}%</td>
          <td>{q["n"]:,}</td>
        </tr>"""

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>NBA XGBoost — Detailed Analysis Report</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
<style>
  :root {{
    --bg:#0f1117; --card:#1a1d27; --border:#2a2d3e;
    --text:#e2e8f0; --muted:#94a3b8; --accent:#3b82f6;
    --green:#22c55e; --orange:#f97316; --purple:#a855f7;
  }}
  *{{ box-sizing:border-box; margin:0; padding:0; }}
  body{{ background:var(--bg); color:var(--text); font-family:'Segoe UI',system-ui,sans-serif; padding:28px; max-width:1400px; margin:0 auto; }}
  h1{{ font-size:1.9rem; font-weight:700; margin-bottom:4px; }}
  .subtitle{{ color:var(--muted); font-size:.88rem; margin-bottom:32px; }}
  section{{ margin-bottom:36px; }}
  section > h2{{ font-size:1.15rem; font-weight:600; margin-bottom:16px;
    border-left:3px solid var(--accent); padding-left:10px; }}
  .kpi-grid{{ display:grid; grid-template-columns:repeat(6,1fr); gap:14px; margin-bottom:20px; }}
  .card{{ background:var(--card); border:1px solid var(--border); border-radius:12px; padding:18px; }}
  .card h3{{ font-size:.72rem; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); margin-bottom:8px; }}
  .big{{ font-size:2rem; font-weight:700; line-height:1; }}
  .blue{{ color:var(--accent); }} .green{{ color:var(--green); }} .orange{{ color:var(--orange); }} .purple{{ color:var(--purple); }}
  .sub{{ font-size:.75rem; color:var(--muted); margin-top:4px; }}
  .chart-card{{ background:var(--card); border:1px solid var(--border); border-radius:12px; padding:20px; margin-bottom:16px; }}
  .chart-card h2{{ font-size:.95rem; font-weight:600; margin-bottom:14px; color:var(--text); }}
  .chart-wrap{{ position:relative; }}
  .grid-2{{ display:grid; grid-template-columns:1fr 1fr; gap:16px; }}
  table{{ width:100%; border-collapse:collapse; font-size:.83rem; }}
  th{{ text-align:left; padding:9px 12px; color:var(--muted); font-weight:600; font-size:.72rem; text-transform:uppercase; border-bottom:1px solid var(--border); }}
  td{{ padding:9px 12px; border-bottom:1px solid var(--border); }}
  tr:last-child td{{ border-bottom:none; }}
  .nav{{ display:flex; gap:8px; margin-bottom:24px; flex-wrap:wrap; }}
  .nav a{{ background:var(--card); border:1px solid var(--border); border-radius:8px; padding:6px 14px;
    color:var(--muted); text-decoration:none; font-size:.85rem; transition:all .15s; }}
  .nav a:hover{{ background:var(--accent); color:#fff; border-color:var(--accent); }}
  @media(max-width:1100px){{ .kpi-grid{{ grid-template-columns:repeat(3,1fr); }} .grid-2{{ grid-template-columns:1fr; }} }}
  @media(max-width:600px){{ .kpi-grid{{ grid-template-columns:1fr 1fr; }} }}
</style>
</head>
<body>

<h1>NBA XGBoost — Detailed Analysis Report</h1>
<p class="subtitle">
  Trained {trained_at} UTC &nbsp;·&nbsp;
  {n_tr:,} train / {n_te:,} test rows &nbsp;·&nbsp;
  20 features &nbsp;·&nbsp;
  GroupKFold-3 · RandomizedSearchCV-40
</p>

<nav class="nav">
  <a href="#kpi">Overall KPIs</a>
  <a href="#quarter">By Quarter</a>
  <a href="#minute">Minute-by-Minute</a>
  <a href="#snapshot">By Snapshot Index</a>
</nav>

<!-- ── Overall KPIs ── -->
<section id="kpi">
  <h2>Overall Test-Set Performance</h2>
  <div class="kpi-grid">
    <div class="card"><h3>Home MAE</h3><div class="big orange">{overall_home_mae:.2f}<span style="font-size:1rem"> pts</span></div><div class="sub">Avg absolute error</div></div>
    <div class="card"><h3>Away MAE</h3><div class="big orange">{overall_away_mae:.2f}<span style="font-size:1rem"> pts</span></div><div class="sub">Avg absolute error</div></div>
    <div class="card"><h3>Home RMSE</h3><div class="big blue">{overall_home_rmse:.2f}<span style="font-size:1rem"> pts</span></div><div class="sub">Root mean square error</div></div>
    <div class="card"><h3>Away RMSE</h3><div class="big blue">{overall_away_rmse:.2f}<span style="font-size:1rem"> pts</span></div><div class="sub">Root mean square error</div></div>
    <div class="card"><h3>Home R²</h3><div class="big green">{overall_home_r2:.3f}</div><div class="sub">Variance explained</div></div>
    <div class="card"><h3>Away R²</h3><div class="big green">{overall_away_r2:.3f}</div><div class="sub">Variance explained</div></div>
  </div>
</section>

<!-- ── By Quarter ── -->
<section id="quarter">
  <h2>By Quarter</h2>
  <div class="chart-card" style="margin-bottom:16px">
    <h2>Quarter Summary Table</h2>
    <table>
      <tr>
        <th>Quarter</th>
        <th>Home MAE</th><th>Away MAE</th>
        <th>Home RMSE</th><th>Away RMSE</th>
        <th>Home ±5%</th><th>Away ±5%</th>
        <th>Home ±10%</th><th>Away ±10%</th>
        <th>N Rows</th>
      </tr>
      {q_table_rows}
    </table>
  </div>
  <div class="grid-2">
    <div class="chart-card">
      <h2>MAE by Quarter (Home vs Away)</h2>
      <div class="chart-wrap" style="height:240px"><canvas id="qt_mae_bar"></canvas></div>
    </div>
    <div class="chart-card">
      <h2>Within ±5 pts by Quarter (%)</h2>
      <div class="chart-wrap" style="height:240px"><canvas id="qt_w5_bar"></canvas></div>
    </div>
  </div>
  <script>
  (function(){{
    const qlabels = {q_labels};
    const q_hm = {js_arr(quarter_data, "home_mae")};
    const q_am = {js_arr(quarter_data, "away_mae")};
    const q_hw5= {js_arr(quarter_data, "home_w5")};
    const q_aw5= {js_arr(quarter_data, "away_w5")};
    const q_hw10={js_arr(quarter_data, "home_w10")};
    const q_aw10={js_arr(quarter_data, "away_w10")};
    const gridColor = '#2a2d3e', tickColor = '#94a3b8';
    function mkBar(id, datasets, ylabel) {{
      new Chart(document.getElementById(id), {{
        type:'bar',
        data:{{ labels:qlabels, datasets }},
        options:{{
          responsive:true, maintainAspectRatio:false, animation:false,
          plugins:{{ legend:{{ labels:{{ color:tickColor }} }} }},
          scales:{{
            x:{{ ticks:{{ color:tickColor }}, grid:{{ color:gridColor }} }},
            y:{{ ticks:{{ color:tickColor }}, grid:{{ color:gridColor }},
                 title:{{ display:true, text:ylabel, color:tickColor }} }},
          }}
        }}
      }});
    }}
    mkBar('qt_mae_bar',
      [{{ label:'Home MAE', data:q_hm, backgroundColor:'#3b82f6', borderRadius:6 }},
       {{ label:'Away MAE', data:q_am, backgroundColor:'#a855f7', borderRadius:6 }}],
      'Points');
    mkBar('qt_w5_bar',
      [{{ label:'Home ±5%', data:q_hw5, backgroundColor:'#22c55e', borderRadius:6 }},
       {{ label:'Away ±5%', data:q_aw5, backgroundColor:'#f97316', borderRadius:6 }}],
      '%');
  }})();
  </script>
</section>

<!-- ── Minute-by-Minute ── -->
<section id="minute">
  <h2>Minute-by-Minute (Game Minutes 1–48)</h2>
  <p style="color:var(--muted);font-size:.83rem;margin-bottom:16px">
    Each data point = all test snapshots recorded at that game minute. Accuracy improves steadily through the game as less final score remains to predict.
  </p>
  {minute_html}
</section>

<!-- ── By Snapshot Index ── -->
<section id="snapshot">
  <h2>By Snapshot Index Within Game</h2>
  <p style="color:var(--muted);font-size:.83rem;margin-bottom:16px">
    Snapshot #1 is the first recorded event in a game (~30s elapsed). Snapshot #96 is near the final buzzer.
    This shows the learning curve: how much each additional snapshot of game data reduces prediction error.
  </p>
  {snapshot_html}
</section>

</body>
</html>"""

    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)
    log(f"  Saved: {out_path}")


# ─────────────────────────────────────────────────────────────────────────────
# MAIN
# ─────────────────────────────────────────────────────────────────────────────

def main():
    t0 = time.time()

    # ── Load data ──────────────────────────────────────────────────────────────
    log("[1/6] Loading snapshots ...")
    with open(SNAPSHOTS_FILE) as f:
        snapshots = json.load(f)
    all_rows = snapshots["rows"]
    log(f"      {len(all_rows):,} rows")

    with open(ENCODER_FILE) as f:
        encoder = json.load(f)
    abb_to_idx = encoder["ABB_TO_IDX"]

    with open(METADATA_FILE) as f:
        meta = json.load(f)
    feature_names = meta["features"]
    log(f"      {len(feature_names)} features: {feature_names}")

    # ── Build per-game index ───────────────────────────────────────────────────
    log("[2/6] Grouping by game ...")
    game_rows_by_id = {}
    for r in all_rows:
        game_rows_by_id.setdefault(r["game_id"], []).append(r)
    for gid in game_rows_by_id:
        game_rows_by_id[gid].sort(key=lambda r: r["elapsed_sec"])
    n_games = len(game_rows_by_id)
    log(f"      {n_games:,} games")

    # ── Team strength ──────────────────────────────────────────────────────────
    log("[3/6] Computing team strength ...")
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
        t: {"avg_scored": scored[t]/counts[t], "avg_allowed": allowed[t]/counts[t]}
        for t in counts
    }
    log(f"      {len(team_strength)} teams")

    # ── Feature generation ─────────────────────────────────────────────────────
    log("[4/6] Generating features ...")
    feat_blocks, yh_list, ya_list, meta_list = [], [], [], []
    t_feat = time.time()
    for i, (gid, g_rows) in enumerate(game_rows_by_id.items()):
        block = compute_game_features(g_rows, abb_to_idx, team_strength, feature_names)
        feat_blocks.append(block)
        for snap_idx, r in enumerate(g_rows):
            yh_list.append(r["label_home"])
            ya_list.append(r["label_away"])
            meta_list.append({
                "elapsed_sec":  r["elapsed_sec"],
                "snap_idx":     snap_idx + 1,   # 1-based
                "quarter":      min(4, int(r["elapsed_sec"] / QUARTER_SECONDS) + 1),
                "elapsed_min":  int(r["elapsed_sec"] / 60) + 1,
            })
        if (i + 1) % 1000 == 0:
            log(f"      {i+1:,}/{n_games:,} games  ({time.time()-t_feat:.0f}s)")

    X       = np.vstack(feat_blocks)
    y_home  = np.array(yh_list, dtype=np.float32)
    y_away  = np.array(ya_list, dtype=np.float32)
    log(f"      X shape: {X.shape}  ({time.time()-t_feat:.1f}s)")

    # ── Load models & predict ──────────────────────────────────────────────────
    log("[5/6] Loading models and predicting ...")
    model_home = XGBRegressor()
    model_away = XGBRegressor()
    model_home.load_model(HOME_MODEL)
    model_away.load_model(AWAY_MODEL)
    log(f"      Models loaded. Predicting {len(X):,} rows ...")
    ph = model_home.predict(X).astype(np.float32)
    pa = model_away.predict(X).astype(np.float32)
    log(f"      Done. Overall MAE — Home: {mean_absolute_error(y_home, ph):.4f}  Away: {mean_absolute_error(y_away, pa):.4f}")

    # ── Bucket metrics ─────────────────────────────────────────────────────────
    log("[6/6] Computing bucket metrics ...")
    elapsed_min_arr = np.array([m["elapsed_min"] for m in meta_list])
    snap_idx_arr    = np.array([m["snap_idx"]    for m in meta_list])
    quarter_arr     = np.array([m["quarter"]     for m in meta_list])

    # Quarter labels
    q_name = {1: "Q1 (0–12 min)", 2: "Q2 (12–24 min)", 3: "Q3 (24–36 min)", 4: "Q4 (36–48 min)"}
    quarter_name_arr = np.array([q_name[q] for q in quarter_arr])
    quarter_data = bucket_metrics(y_home, ph, y_away, pa,
                                  list(q_name.values()), quarter_name_arr, min_n=10)

    minute_data  = bucket_metrics(y_home, ph, y_away, pa,
                                  list(range(1, 49)), elapsed_min_arr, min_n=50)

    # Cap snapshot index at 96 (some OT games may go higher)
    snap_idx_capped = np.clip(snap_idx_arr, 1, 96)
    snapshot_data = bucket_metrics(y_home, ph, y_away, pa,
                                   list(range(1, 97)), snap_idx_capped, min_n=50)

    log(f"      Minutes: {len(minute_data)}  |  Snapshots: {len(snapshot_data)}  |  Quarters: {len(quarter_data)}")

    # ── Save analysis JSON ─────────────────────────────────────────────────────
    analysis = {
        "generated_at": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        "total_rows": len(X),
        "n_games": n_games,
        "by_minute":   minute_data,
        "by_snapshot": snapshot_data,
        "by_quarter":  quarter_data,
    }
    out_json = os.path.join(DATA_DIR, "model_analysis.json")
    with open(out_json, "w") as f:
        json.dump(analysis, f, indent=2, cls=_NpEncoder)
    log(f"  Saved: {out_json}")

    # ── Generate HTML ──────────────────────────────────────────────────────────
    generate_html(minute_data, snapshot_data, quarter_data, meta, OUT_HTML)

    log(f"\nDone in {time.time()-t0:.0f}s  ({(time.time()-t0)/60:.1f} min)")
    log(f"Open: {OUT_HTML}")


if __name__ == "__main__":
    main()
