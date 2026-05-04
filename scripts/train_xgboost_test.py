"""
train_xgboost_test.py  —  Fast smoke-test of the full training pipeline
=======================================================================
Samples 100 random games (~9,400 rows) from training_snapshots.json and
runs every stage of train_xgboost.py end-to-end:

  A) Feature generation
  B) Correlation + importance filter
  C) GroupKFold CV (3 splits for speed)
  D) RandomizedSearchCV (5 iterations)
  E) Metrics report + model export

Outputs go to public/data/ with a _test suffix so they never overwrite
real model files:
  xgb_home_test.json
  xgb_away_test.json
  model_metadata_test.json

Run with:
  python -u scripts/train_xgboost_test.py
"""

import sys
# Force unbuffered output even if -u flag was forgotten
import os
os.environ["PYTHONUNBUFFERED"] = "1"

import json
import math
import random
import time
from datetime import datetime, timezone

import numpy as np
from sklearn.model_selection import GroupKFold, RandomizedSearchCV
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from xgboost import XGBRegressor

# ── Config ────────────────────────────────────────────────────────────────────
SAMPLE_GAMES       = 100      # number of games to sample
RANDOM_SEED        = 42
N_SPLITS           = 3        # GroupKFold splits (full script uses 5)
N_ITER_SEARCH      = 5        # RandomizedSearchCV iterations (full uses 60)

BASE_DIR       = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR       = os.path.join(BASE_DIR, "public", "data")
SNAPSHOTS_FILE = os.path.join(DATA_DIR, "training_snapshots.json")
ENCODER_FILE   = os.path.join(DATA_DIR, "team_encoder.json")
HOME_MODEL     = os.path.join(DATA_DIR, "xgb_home_test.json")
AWAY_MODEL     = os.path.join(DATA_DIR, "xgb_away_test.json")
METADATA_FILE  = os.path.join(DATA_DIR, "model_metadata_test.json")

LEAGUE_AVG_PACE = 220.0
QUARTER_SECONDS = 720
GAME_SECONDS    = 2880
SEASON_IDX      = {"2022-23": 0, "2023-24": 1, "2024-25": 2}

def log(msg):
    print(msg, flush=True)

# ── Feature helpers (identical to train_xgboost.py) ──────────────────────────

def score_at_t(rows_game, t):
    best = None
    for r in rows_game:
        if r["elapsed_sec"] <= t:
            best = r
    return best

def derive_quarter_pts(elapsed_sec, current_home, current_away, game_rows_by_id, game_id):
    rows = game_rows_by_id.get(game_id, [])
    if not rows:
        return 0, 0, 0, 0, 0

    q1_home = q1_away = q1_total = q2_total = q3_total = 0

    q1_end = score_at_t(rows, QUARTER_SECONDS)
    q2_end = score_at_t(rows, 2 * QUARTER_SECONDS)
    q3_end = score_at_t(rows, 3 * QUARTER_SECONDS)

    if q1_end and elapsed_sec >= QUARTER_SECONDS:
        q1_home  = q1_end["current_home"]
        q1_away  = q1_end["current_away"]
        q1_total = q1_home + q1_away

    if q2_end and elapsed_sec >= 2 * QUARTER_SECONDS:
        q2_total = (q2_end["current_home"] - q1_home) + (q2_end["current_away"] - q1_away)

    if q3_end and elapsed_sec >= 3 * QUARTER_SECONDS and q2_end:
        q3_total = (q3_end["current_home"] - q2_end["current_home"]) + \
                   (q3_end["current_away"] - q2_end["current_away"])

    return q1_total, q2_total, q3_total, q1_home, q1_away


def derive_momentum(elapsed_sec, current_home, current_away, game_rows_by_id, game_id):
    rows = game_rows_by_id.get(game_id, [])
    if not rows:
        return 0, 0, 0, 0, 0, 0

    def sh(t):
        b = score_at_t(rows, t)
        return (b["current_home"], b["current_away"]) if b else (0, 0)

    h30,  a30  = sh(max(0, elapsed_sec - 30))
    h2m,  a2m  = sh(max(0, elapsed_sec - 120))
    h5m,  a5m  = sh(max(0, elapsed_sec - 300))

    pts_last_30   = max(0, (current_home - h30)  + (current_away - a30))
    pts_last_2min = max(0, (current_home - h2m)  + (current_away - a2m))
    pts_last_5min = max(0, (current_home - h5m)  + (current_away - a5m))
    home_last_2min = max(0, current_home - h2m)
    away_last_2min = max(0, current_away - a2m)
    return pts_last_30, pts_last_2min, pts_last_5min, home_last_2min, away_last_2min, home_last_2min - away_last_2min


def generate_features(row, abb_to_idx, team_strength, game_rows_by_id):
    elapsed  = row["elapsed_sec"]
    ch, ca   = row["current_home"], row["current_away"]
    game_id  = row["game_id"]
    season   = row["season"]
    date_str = row.get("date", "2024-01-01")

    game_progress    = elapsed / GAME_SECONDS
    elapsed_min      = elapsed / 60.0
    quarter          = min(4, int(elapsed / QUARTER_SECONDS) + 1)
    sec_in_quarter   = elapsed % QUARTER_SECONDS
    quarter_progress = sec_in_quarter / QUARTER_SECONDS
    remaining_sec    = GAME_SECONDS - elapsed
    is_second_half   = 1 if elapsed > GAME_SECONDS / 2 else 0

    current_total  = ch + ca
    score_diff     = ch - ca
    home_pct       = ch / current_total if current_total > 0 else 0.5
    is_tied        = 1 if score_diff == 0 else 0

    current_pace = (current_total / game_progress) if game_progress > 0 else LEAGUE_AVG_PACE
    home_pace    = (ch / game_progress)            if game_progress > 0 else LEAGUE_AVG_PACE / 2
    away_pace    = (ca / game_progress)            if game_progress > 0 else LEAGUE_AVG_PACE / 2
    pace_vs_avg  = current_pace - LEAGUE_AVG_PACE

    rows_game  = game_rows_by_id.get(game_id, [])
    pts_3m_ago = (score_at_t(rows_game, max(0, elapsed - 360)) or {}).get
    def total_at(t):
        b = score_at_t(rows_game, t)
        return (b["current_home"] + b["current_away"]) if b else 0
    pace_delta = total_at(max(0, elapsed - 360)) - total_at(max(0, elapsed - 720))
    pace_delta = max(0, current_total - total_at(max(0, elapsed - 360))) - \
                 max(0, total_at(max(0, elapsed - 360)) - total_at(max(0, elapsed - 720)))

    q1_total, q2_total, q3_total, q1_home, q1_away = derive_quarter_pts(
        elapsed, ch, ca, game_rows_by_id, game_id)

    pts30, pts2m, pts5m, h2m, a2m, mom = derive_momentum(
        elapsed, ch, ca, game_rows_by_id, game_id)

    h_str = team_strength.get(row["home_team"], {})
    a_str = team_strength.get(row["away_team"], {})
    has  = h_str.get("avg_scored",  110.0)
    haa  = h_str.get("avg_allowed", 110.0)
    aas  = a_str.get("avg_scored",  110.0)
    aaa  = a_str.get("avg_allowed", 110.0)

    try:
        month = int(date_str.split("-")[1])
    except Exception:
        month = 1

    return {
        "elapsed_sec": elapsed, "elapsed_min": elapsed_min,
        "game_progress": game_progress, "quarter": quarter,
        "sec_in_quarter": sec_in_quarter, "quarter_progress": quarter_progress,
        "remaining_sec": remaining_sec, "is_second_half": is_second_half,
        "current_home": ch, "current_away": ca, "current_total": current_total,
        "score_diff": score_diff, "abs_score_diff": abs(score_diff),
        "home_pct": home_pct, "is_tied": is_tied,
        "current_pace": current_pace, "home_pace": home_pace, "away_pace": away_pace,
        "q1_total_pts": q1_total, "q2_total_pts": q2_total, "q3_total_pts": q3_total,
        "q1_home_pts": q1_home, "q1_away_pts": q1_away,
        "pace_vs_avg": pace_vs_avg, "pace_delta": pace_delta,
        "pts_last_30s": pts30, "pts_last_2min": pts2m, "pts_last_5min": pts5m,
        "home_pts_last_2min": h2m, "away_pts_last_2min": a2m, "momentum_diff": mom,
        "home_team_idx": abb_to_idx.get(row["home_team"], 0),
        "away_team_idx": abb_to_idx.get(row["away_team"], 0),
        "home_avg_scored": has, "home_avg_allowed": haa,
        "away_avg_scored": aas, "away_avg_allowed": aaa,
        "expected_total": (has + aaa + aas + haa) / 2,
        "expected_diff":  (has + aaa - aas - haa) / 2,
        "season_idx": SEASON_IDX.get(season, 1),
        "month": month,
    }


def correlation_filter(X, names, threshold=0.95):
    corr  = np.corrcoef(X.T)
    vars  = X.var(axis=0)
    n     = len(names)
    drop  = set()
    for i in range(n):
        if i in drop: continue
        for j in range(i + 1, n):
            if j in drop: continue
            if abs(corr[i, j]) > threshold:
                drop.add(j if vars[i] >= vars[j] else i)
    kept = [i for i in range(n) if i not in drop]
    return kept, [names[i] for i in kept]


def importance_filter(X, y, names, threshold_pct=0.01):
    m = XGBRegressor(n_estimators=50, max_depth=4, learning_rate=0.1,
                     subsample=0.8, tree_method="hist", random_state=RANDOM_SEED, n_jobs=-1)
    m.fit(X, y)
    imps   = m.feature_importances_
    max_i  = imps.max()
    kept   = [i for i, v in enumerate(imps) if v >= max_i * threshold_pct]
    ranked = sorted(zip(names, imps), key=lambda x: -x[1])
    return kept, [names[i] for i in kept], ranked


# ── Main ──────────────────────────────────────────────────────────────────────

def main():
    t0 = time.time()
    log(f"{'='*60}")
    log(f"  XGBoost SMOKE TEST  ({SAMPLE_GAMES} games)")
    log(f"{'='*60}\n")

    # ── Load data ─────────────────────────────────────────────────────────────
    log(f"[1/6] Loading {SNAPSHOTS_FILE} ...")
    if not os.path.exists(SNAPSHOTS_FILE):
        sys.exit(f"ERROR: {SNAPSHOTS_FILE} not found.")
    with open(SNAPSHOTS_FILE) as f:
        snapshots = json.load(f)
    all_rows = snapshots["rows"]
    log(f"      Total rows in file: {len(all_rows):,}")

    if not os.path.exists(ENCODER_FILE):
        sys.exit(f"ERROR: {ENCODER_FILE} not found.")
    with open(ENCODER_FILE) as f:
        encoder = json.load(f)
    abb_to_idx = encoder["ABB_TO_IDX"]

    # ── Sample SAMPLE_GAMES unique game IDs ───────────────────────────────────
    log(f"[2/6] Sampling {SAMPLE_GAMES} games ...")
    all_game_ids = list({r["game_id"] for r in all_rows})
    random.seed(RANDOM_SEED)
    sampled_ids  = set(random.sample(all_game_ids, min(SAMPLE_GAMES, len(all_game_ids))))
    rows         = [r for r in all_rows if r["game_id"] in sampled_ids]
    log(f"      Sampled rows: {len(rows):,}  (from {len(sampled_ids)} games)")

    # ── Per-game index ─────────────────────────────────────────────────────────
    game_rows_by_id = {}
    for r in rows:
        game_rows_by_id.setdefault(r["game_id"], []).append(r)
    for gid in game_rows_by_id:
        game_rows_by_id[gid].sort(key=lambda r: r["elapsed_sec"])

    # ── Team strength ──────────────────────────────────────────────────────────
    log("[3/6] Computing team strength ...")
    scored, allowed, counts = {}, {}, {}
    seen = set()
    for r in rows:
        gid = r["game_id"]
        if gid in seen: continue
        seen.add(gid)
        for team, pts_for, pts_against in [
            (r["home_team"], r["label_home"], r["label_away"]),
            (r["away_team"], r["label_away"], r["label_home"]),
        ]:
            scored[team]  = scored.get(team, 0.0)  + pts_for
            allowed[team] = allowed.get(team, 0.0) + pts_against
            counts[team]  = counts.get(team, 0)    + 1

    team_strength = {
        t: {"avg_scored":  scored[t] / counts[t],
            "avg_allowed": allowed[t] / counts[t]}
        for t in counts
    }

    # ── Feature generation ─────────────────────────────────────────────────────
    log(f"[4/6] Generating features for {len(rows):,} rows ...")
    feat_dicts = []
    for i, row in enumerate(rows):
        feat_dicts.append(generate_features(row, abb_to_idx, team_strength, game_rows_by_id))
        if (i + 1) % 1000 == 0:
            log(f"      {i+1:,} / {len(rows):,} ({(i+1)/len(rows)*100:.0f}%)")

    feat_names = list(feat_dicts[0].keys())
    X_raw  = np.array([[fd[k] for k in feat_names] for fd in feat_dicts], dtype=np.float32)
    y_home = np.array([r["label_home"] for r in rows], dtype=np.float32)
    y_away = np.array([r["label_away"] for r in rows], dtype=np.float32)
    gids   = np.array([r["game_id"]    for r in rows])
    log(f"      Raw feature matrix: {X_raw.shape}")

    # ── Feature selection ──────────────────────────────────────────────────────
    log("[5/6] Feature selection ...")

    kept_c, names_c = correlation_filter(X_raw, feat_names)
    X_c = X_raw[:, kept_c]
    log(f"      After correlation filter: {len(names_c)} features (dropped {len(feat_names)-len(names_c)})")

    kept_i, names_i, ranked = importance_filter(X_c, y_home, names_c)
    X_sel = X_c[:, kept_i]
    log(f"      After importance filter:  {len(names_i)} features (dropped {len(names_c)-len(names_i)})")
    log(f"      Selected: {names_i}")

    log("\n      Top-10 feature importance:")
    for name, imp in ranked[:10]:
        log(f"        {name:<28} {imp:.4f}")

    # ── Train / test split (game-level) ────────────────────────────────────────
    unique_gids = list(set(gids.tolist()))
    np.random.seed(RANDOM_SEED)
    np.random.shuffle(unique_gids)
    train_set = set(unique_gids[:int(len(unique_gids) * 0.8)])

    train_mask = np.array([g in train_set for g in gids])
    test_mask  = ~train_mask
    X_tr, X_te = X_sel[train_mask], X_sel[test_mask]
    yh_tr, yh_te = y_home[train_mask], y_home[test_mask]
    ya_tr, ya_te = y_away[train_mask], y_away[test_mask]
    g_tr = gids[train_mask]
    log(f"\n      Train rows: {X_tr.shape[0]:,}  |  Test rows: {X_te.shape[0]:,}")

    # ── RandomizedSearchCV ─────────────────────────────────────────────────────
    log(f"\n[6/6] RandomizedSearchCV ({N_ITER_SEARCH} iter, GroupKFold({N_SPLITS})) ...")
    param_dist = {
        "n_estimators":     [100, 200],
        "max_depth":        [4, 5],
        "learning_rate":    [0.05, 0.1],
        "subsample":        [0.8, 0.9],
        "colsample_bytree": [0.8, 1.0],
        "min_child_weight": [3, 5],
        "gamma":            [0, 0.1],
    }
    gkf = GroupKFold(n_splits=N_SPLITS)
    base = XGBRegressor(tree_method="hist", random_state=RANDOM_SEED, n_jobs=-1)

    def run_search(y_tr, label):
        log(f"      Fitting {label} model ...")
        srch = RandomizedSearchCV(base, param_dist, n_iter=N_ITER_SEARCH,
                                  scoring="neg_mean_absolute_error",
                                  cv=gkf, random_state=RANDOM_SEED,
                                  n_jobs=1, verbose=0, refit=True)
        srch.fit(X_tr, y_tr, groups=g_tr)
        log(f"      {label} best CV MAE: {-srch.best_score_:.2f} pts")
        log(f"      {label} best params: {srch.best_params_}")
        return srch.best_estimator_

    model_home = run_search(yh_tr, "Home")
    model_away = run_search(ya_tr, "Away")

    # ── Evaluation ─────────────────────────────────────────────────────────────
    ph = model_home.predict(X_te)
    pa = model_away.predict(X_te)

    def stats(y_true, y_pred, label):
        mae  = mean_absolute_error(y_true, y_pred)
        rmse = math.sqrt(mean_squared_error(y_true, y_pred))
        r2   = r2_score(y_true, y_pred)
        w5   = (np.abs(y_true - y_pred) <= 5).mean() * 100
        w10  = (np.abs(y_true - y_pred) <= 10).mean() * 100
        log(f"\n  {label} Score Model:")
        log(f"    MAE:          {mae:.2f} pts")
        log(f"    RMSE:         {rmse:.2f} pts")
        log(f"    R²:           {r2:.3f}")
        log(f"    Within 5 pts: {w5:.1f}%")
        log(f"    Within 10 pts:{w10:.1f}%")
        return mae

    log("\n" + "="*60)
    log("  HOLD-OUT RESULTS")
    log("="*60)
    mae_h = stats(yh_te, ph, "Home")
    mae_a = stats(ya_te, pa, "Away")

    # ── Save test models ───────────────────────────────────────────────────────
    log("\nSaving test models ...")
    model_home.save_model(HOME_MODEL)
    model_away.save_model(AWAY_MODEL)

    metadata = {
        "base_score_home": float(round(float(yh_tr.mean()), 4)),
        "base_score_away": float(round(float(ya_tr.mean()), 4)),
        "features":        names_i,
        "n_features":      len(names_i),
        "home_mae":        round(mae_h, 4),
        "away_mae":        round(mae_a, 4),
        "trained_at":      datetime.now(timezone.utc).isoformat(),
        "test_run":        True,
        "sample_games":    SAMPLE_GAMES,
    }
    with open(METADATA_FILE, "w") as f:
        json.dump(metadata, f, indent=2)

    elapsed = time.time() - t0
    log(f"\nSaved: {HOME_MODEL}")
    log(f"Saved: {AWAY_MODEL}")
    log(f"Saved: {METADATA_FILE}")
    log(f"\n{'='*60}")
    log(f"  SMOKE TEST PASSED  ({elapsed:.0f}s total)")
    log(f"{'='*60}\n")


if __name__ == "__main__":
    main()
