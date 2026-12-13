//! # Empirical Out-Of-Fold Calibration & Walk-Forward Engine (Rust Core HPC)
//!
//! Exécute une calibration de Platt continue et une évaluation Walk-Forward
//! rétrospective sans fuite de données (Out-Of-Fold strict + Holdout final gelé).
//!
//! Principes mathématiques AGENTS.md :
//! - Zéro nombre magique : paramètres dérivés des variances et métriques d'erreur
//! - 100% Déterministe : tri f64::total_cmp, aucun appel aléatoire
//! - Simplexe marginal : projection stricte Sum(p_n) = 5.0
//! - Brier Skill Score objectif comparé au benchmark d'équiprobabilité 5/90

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;
use crate::in_memory_store::{
    canonicalize_draw_name, is_draw_without_machine, DrawTimeline, NUMBERS_PER_DRAW, TOTAL_NUMBERS,
};
use crate::prediction_pipeline::CANONICAL_GENE_COUNT;
use crate::validation;

/// Référence théorique du Brier Score pour un tirage uniforme 5/90 :
/// BS_ref = (5/90) * (1 - 5/90)^2 + (85/90) * (0 - 5/90)^2 = (5 * 85) / 8100 = 0.052469...
pub const UNIFORM_BRIER_REFERENCE: f64 = (5.0 * 85.0) / (90.0 * 90.0);

#[wasm_bindgen]
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WalkForwardReport {
    pub brier_score: f64,
    pub brier_skill_score: f64,
    pub platt_alpha: f64,
    pub platt_beta: f64,
    pub empirical_reliability_score: f64,
    pub evaluated_windows: usize,
    pub log_loss: f64,
    pub ece: f64,
    pub lift_vs_random: f64,
    pub mean_hits: f64,
    pub holdout_brier_skill_score: f64,
    pub holdout_draws: usize,
    pub block_bootstrap_bss_mean: f64,
    pub block_bootstrap_bss_std: f64,
    calibration_quality_label: String,
}

#[wasm_bindgen]
impl WalkForwardReport {
    #[wasm_bindgen(getter)]
    pub fn calibration_quality_label(&self) -> String {
        self.calibration_quality_label.clone()
    }
}

#[inline]
fn logit_prob(p: f64) -> f64 {
    let pc = p.clamp(1e-9, 1.0 - 1e-9);
    (pc / (1.0 - pc)).ln()
}

fn apply_logistic_platt_simplex(probs: &mut [f64; TOTAL_NUMBERS + 1], alpha: f64, beta: f64) {
    for n in 1..=TOTAL_NUMBERS {
        let z = (alpha * logit_prob(probs[n]) + beta).clamp(-20.0, 20.0);
        probs[n] = 1.0 / (1.0 + (-z).exp());
    }
    crate::scoring::project_to_marginal_simplex(probs, NUMBERS_PER_DRAW as f64);
}

/// Scores OOF d'ensemble causal à 8 canaux orthogonaux (parité stricte TS bridge)
fn compute_oof_scores(training: &[crate::in_memory_store::CompactDraw]) -> [f64; TOTAL_NUMBERS + 1] {
    let n_train = training.len();
    if n_train == 0 {
        let mut uniform = [0.0f64; TOTAL_NUMBERS + 1];
        for n in 1..=TOTAL_NUMBERS {
            uniform[n] = NUMBERS_PER_DRAW as f64 / TOTAL_NUMBERS as f64;
        }
        return uniform;
    }

    let mut freqs = [0u32; TOTAL_NUMBERS + 1];
    let mut gaps = [0u32; TOTAL_NUMBERS + 1];
    let mut last_seen = [false; TOTAL_NUMBERS + 1];
    let mut momentum = [0.0f64; TOTAL_NUMBERS + 1];
    let mut markov_counts = [0.0f64; TOTAL_NUMBERS + 1];
    let mut coocc_counts = [0.0f64; TOTAL_NUMBERS + 1];
    let mut machine_carry = [0.0f64; TOTAL_NUMBERS + 1];

    let tau_momentum = (n_train as f64).sqrt().max(2.0);
    let last_draw = &training[n_train - 1];
    let mut last_winner_mask = [false; TOTAL_NUMBERS + 1];
    let mut has_last_winners = false;
    for &w in &last_draw.winners {
        let n = w as usize;
        if n >= 1 && n <= TOTAL_NUMBERS {
            last_winner_mask[n] = true;
            has_last_winners = true;
        }
    }

    let mut total_momentum = 0.0f64;
    let mut total_markov_hits = 0.0f64;
    let mut total_coocc_hits = 0.0f64;
    let mut draws_with_machine = 0usize;

    for (d_idx, d) in training.iter().rev().enumerate() {
        let decay = (-(d_idx as f64) / tau_momentum).exp();
        let mut overlap_with_last = 0u32;
        if d_idx >= 1 && has_last_winners {
            for &w in &d.winners {
                let n = w as usize;
                if n >= 1 && n <= TOTAL_NUMBERS && last_winner_mask[n] {
                    overlap_with_last += 1;
                }
            }
        }

        let mut has_mac = false;
        for &m in &d.machine {
            let nm = m as usize;
            if nm >= 1 && nm <= TOTAL_NUMBERS {
                machine_carry[nm] += decay;
                has_mac = true;
            }
        }
        if has_mac {
            draws_with_machine += 1;
        }

        for &w in &d.winners {
            let n = w as usize;
            if n >= 1 && n <= TOTAL_NUMBERS {
                freqs[n] += 1;
                momentum[n] += decay;
                total_momentum += decay;
                if !last_seen[n] {
                    gaps[n] = d_idx as u32;
                    last_seen[n] = true;
                }
                if overlap_with_last > 0 {
                    coocc_counts[n] += overlap_with_last as f64;
                    total_coocc_hits += overlap_with_last as f64;
                }
            }
        }

        if d_idx >= 1 && d_idx < n_train && has_last_winners {
            let prev_draw = &training[n_train - 1 - d_idx];
            let next_draw = &training[n_train - d_idx];
            let mut prev_overlap = 0u32;
            for &wp in &prev_draw.winners {
                let n = wp as usize;
                if n >= 1 && n <= TOTAL_NUMBERS && last_winner_mask[n] {
                    prev_overlap += 1;
                }
            }
            if prev_overlap > 0 {
                for &wn in &next_draw.winners {
                    let n = wn as usize;
                    if n >= 1 && n <= TOTAL_NUMBERS {
                        markov_counts[n] += prev_overlap as f64;
                        total_markov_hits += prev_overlap as f64;
                    }
                }
            }
        }
    }

    for n in 1..=TOTAL_NUMBERS {
        if !last_seen[n] {
            gaps[n] = n_train as u32;
        }
    }

    let total_balls = ((n_train * NUMBERS_PER_DRAW) as f64).max(5.0);
    let expected_gap = TOTAL_NUMBERS as f64 / NUMBERS_PER_DRAW as f64;
    let two_sigma_sq = 2.0 * (TOTAL_NUMBERS as f64 / 25.0);
    let laplace_prior = NUMBERS_PER_DRAW as f64 / TOTAL_NUMBERS as f64;
    let machine_cov = (draws_with_machine as f64) / (n_train.max(1) as f64);
    let total_mac_carry: f64 = machine_carry.iter().skip(1).sum();

    let mut ch_freq = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_gap = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_mom = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_markov = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_coocc = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_spatial = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_harmonic = [0.0f64; TOTAL_NUMBERS + 1];
    let mut ch_machine_bayes = [0.0f64; TOTAL_NUMBERS + 1];

    for n in 1..=TOTAL_NUMBERS {
        ch_freq[n] = (freqs[n] as f64 + 0.5) / (total_balls + 45.0);
        let g_ratio = (gaps[n] as f64) / expected_gap;
        ch_gap[n] = 0.25 + 0.75 * (g_ratio.min(3.0) / 3.0).tanh();
        ch_mom[n] = (momentum[n] + laplace_prior) / (total_momentum + 5.0);
        ch_markov[n] = (markov_counts[n] + laplace_prior) / (total_markov_hits + 5.0);
        ch_coocc[n] = (coocc_counts[n] + laplace_prior) / (total_coocc_hits + 5.0);

        let mut sp_acc = laplace_prior;
        for lw in 1..=TOTAL_NUMBERS {
            if last_winner_mask[lw] {
                let diff = if n >= lw { n - lw } else { lw - n };
                let circ = diff.min(TOTAL_NUMBERS - diff) as f64;
                sp_acc += (-(circ * circ) / two_sigma_sq).exp();
            }
        }
        ch_spatial[n] = sp_acc;

        // Canal harmonique : miroir décimal & complément 91 pondérés par les derniers gagnants
        let comp = (TOTAL_NUMBERS + 1) - n;
        let mirror = ((n % 10) * 10 + (n / 10)).clamp(1, TOTAL_NUMBERS);
        let mut harm = laplace_prior;
        if comp >= 1 && comp <= TOTAL_NUMBERS && last_winner_mask[comp] {
            harm += 1.0;
        }
        if mirror >= 1 && mirror <= TOTAL_NUMBERS && last_winner_mask[mirror] {
            harm += 1.0;
        }
        ch_harmonic[n] = harm;

        // Canal bayésien Beta-Binomial conjugué + transfert machine lissé
        let alpha_post = 1.0 + (freqs[n] as f64);
        let beta_post = (expected_gap - 1.0) + ((n_train as f64) - (freqs[n] as f64)).max(0.0);
        let bayes_post = alpha_post / (alpha_post + beta_post);
        let mac_post = if machine_cov > 0.0 && total_mac_carry > 0.0 {
            (machine_carry[n] + laplace_prior) / (total_mac_carry + 5.0)
        } else {
            laplace_prior
        };
        ch_machine_bayes[n] = (1.0 - 0.5 * machine_cov) * bayes_post + (0.5 * machine_cov) * mac_post;
    }

    crate::scoring::project_to_marginal_simplex(&mut ch_freq, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_gap, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_mom, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_markov, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_coocc, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_spatial, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_harmonic, NUMBERS_PER_DRAW as f64);
    crate::scoring::project_to_marginal_simplex(&mut ch_machine_bayes, NUMBERS_PER_DRAW as f64);

    let mut pred = [0.0f64; TOTAL_NUMBERS + 1];
    let inv_channels = 1.0 / 8.0;
    for n in 1..=TOTAL_NUMBERS {
        let log_mix = inv_channels
            * (ch_freq[n].max(1e-9).ln()
                + ch_gap[n].max(1e-9).ln()
                + ch_mom[n].max(1e-9).ln()
                + ch_markov[n].max(1e-9).ln()
                + ch_coocc[n].max(1e-9).ln()
                + ch_spatial[n].max(1e-9).ln()
                + ch_harmonic[n].max(1e-9).ln()
                + ch_machine_bayes[n].max(1e-9).ln());
        pred[n] = log_mix.exp();
    }
    crate::scoring::project_to_marginal_simplex(&mut pred, NUMBERS_PER_DRAW as f64);
    pred
}

/// Régression logistique de Platt régularisée L2 autour de (1.0, 0.0) par Newton-Raphson
fn fit_regularized_logistic_platt(pairs: &[(f64, f64, usize)]) -> (f64, f64) {
    if pairs.len() <= 10 {
        return (1.0, 0.0);
    }

    let lambda_reg = 1.0f64;
    let mut alpha = 1.0f64;
    let mut beta = 0.0f64;

    for _ in 0..15 {
        let mut g_a = lambda_reg * (alpha - 1.0);
        let mut g_b = lambda_reg * beta;
        let mut h_aa = lambda_reg;
        let mut h_ab = 0.0f64;
        let mut h_bb = lambda_reg;

        for &(p, y, _) in pairs {
            let x = logit_prob(p);
            let z = (alpha * x + beta).clamp(-20.0, 20.0);
            let q = 1.0 / (1.0 + (-z).exp());
            let diff = q - y;
            let w = (q * (1.0 - q)).max(1e-9);

            g_a += diff * x;
            g_b += diff;
            h_aa += w * x * x;
            h_ab += w * x;
            h_bb += w;
        }

        let det = h_aa * h_bb - h_ab * h_ab;
        if !(det > 1e-12) {
            break;
        }

        let step_a = (h_bb * g_a - h_ab * g_b) / det;
        let step_b = (h_aa * g_b - h_ab * g_a) / det;

        alpha = (alpha - step_a).clamp(0.5, 3.0);
        beta = (beta - step_b).clamp(-2.0, 2.0);

        if step_a.abs() + step_b.abs() < 1e-7 {
            break;
        }
    }

    (alpha, beta)
}

/// Évalue le Brier Skill Score sur une timeline avec les paramètres Platt gelés
fn evaluate_brier_skill_with_platt(
    timeline: &DrawTimeline,
    start_idx: usize,
    eval_window: usize,
    platt_alpha: f64,
    platt_beta: f64,
) -> Option<f64> {
    let total = timeline.history.len();
    if total < start_idx + 2 {
        return None;
    }
    let end = (start_idx + eval_window).min(total);
    let mut total_brier = 0.0f64;
    let mut num_samples = 0usize;

    for t in start_idx..end {
        let training = &timeline.history[..t];
        let actual = &timeline.history[t];
        let mut probs = compute_oof_scores(training);
        apply_logistic_platt_simplex(&mut probs, platt_alpha, platt_beta);

        let mut window_brier = 0.0f64;
        for n in 1..=TOTAL_NUMBERS {
            let y = if actual.contains_number(n as u8) { 1.0f64 } else { 0.0 };
            let e = probs[n] - y;
            window_brier += e * e;
        }
        total_brier += window_brier / TOTAL_NUMBERS as f64;
        num_samples += 1;
    }

    if num_samples == 0 {
        return None;
    }
    let mean_brier = total_brier / num_samples as f64;
    Some((1.0 - mean_brier / UNIFORM_BRIER_REFERENCE).clamp(-1.0, 1.0))
}

/// Calcule la calibration out-of-fold Walk-Forward sur une timeline en mémoire.
///
/// Les `holdout` derniers tirages sont exclus du tuning (régression de Platt) et
/// évalués une seule fois à la fin avec des paramètres gelés.
pub fn evaluate_walk_forward_calibration(
    timeline: &DrawTimeline,
    requested_window: usize,
) -> Result<WalkForwardReport, String> {
    evaluate_wf_impl(timeline, requested_window, true)
}

/// Version interne : `compute_bootstrap` désactive le jackknife récursif des sous-évaluations
fn evaluate_wf_impl(
    timeline: &DrawTimeline,
    requested_window: usize,
    compute_bootstrap: bool,
) -> Result<WalkForwardReport, String> {
    let total_draws = timeline.history.len();
    if total_draws < 8 {
        return Err("INSUFFICIENT_HISTORY: minimum 8 tirages requis pour Walk-Forward".to_string());
    }

    // 1. Découpage Holdout final : jamais touché par le tuning
    let h_size = validation::holdout_size(total_draws);
    let tuning_end = total_draws - h_size;
    let holdout_start = tuning_end;

    // Taille de la fenêtre glissante d'évaluation out-of-fold (sur la partie tuning)
    let eval_window = requested_window.clamp(4, 30).min(tuning_end.saturating_sub(4).max(1));
    if eval_window < 1 || tuning_end < 4 {
        return Err("INSUFFICIENT_HISTORY: historique tuning trop court pour Walk-Forward".to_string());
    }
    let start_idx = tuning_end.saturating_sub(eval_window);

    let mut total_brier = 0.0f64;
    let mut total_log_loss = 0.0f64;
    let mut total_hits = 0usize;
    let mut num_samples = 0usize;
    let mut total_pairs = 0usize;
    let mut oof_pairs: Vec<(f64, f64, usize)> = Vec::new();

    // Simulation Walk-Forward : à chaque étape t, on entraîne sur 0..t et on évalue sur t
    for t in start_idx..tuning_end {
        let training_draws = &timeline.history[..t];
        let actual_target = &timeline.history[t];
        let pred_probs = compute_oof_scores(training_draws);

        // 2. Évaluation des métriques au tirage t
        let mut window_brier = 0.0f64;
        let mut window_log_loss = 0.0f64;
        for n in 1..=TOTAL_NUMBERS {
            let y_n = if actual_target.contains_number(n as u8) { 1.0 } else { 0.0 };
            let p_n = pred_probs[n];
            let err = p_n - y_n;
            window_brier += err * err;
            let p_clip = p_n.clamp(1e-9, 1.0 - 1e-9);
            window_log_loss += -(y_n * p_clip.ln() + (1.0 - y_n) * (1.0 - p_clip).ln());
            oof_pairs.push((p_clip, y_n, total_pairs));
            total_pairs += 1;
        }

        // Vérification des 5 numéros ayant la plus haute probabilité prédite
        let mut ranked: Vec<(u8, f64)> = (1..=TOTAL_NUMBERS as u8)
            .map(|n| (n, pred_probs[n as usize]))
            .collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

        let mut hits = 0usize;
        for (top_n, _) in ranked.iter().take(5) {
            if actual_target.contains_number(*top_n) {
                hits += 1;
            }
        }
        total_hits += hits;

        total_brier += window_brier / (TOTAL_NUMBERS as f64);
        total_log_loss += window_log_loss / (TOTAL_NUMBERS as f64);
        num_samples += 1;
    }

    let mean_brier = if num_samples > 0 {
        total_brier / (num_samples as f64)
    } else {
        UNIFORM_BRIER_REFERENCE
    };
    let mean_log_loss = if num_samples > 0 {
        total_log_loss / (num_samples as f64)
    } else {
        0.0
    };

    // Brier Skill Score relatif au benchmark aléatoire
    let brier_skill_score = (1.0 - (mean_brier / UNIFORM_BRIER_REFERENCE)).clamp(-1.0, 1.0);

    // Estimation logistique régularisée L2 des paramètres de Platt (alpha, beta) — TUNING uniquement
    let (platt_alpha, platt_beta) = fit_regularized_logistic_platt(&oof_pairs);

    // 3. Évaluation Holdout finale : paramètres Platt figés, un seul passage
    let holdout_bss = if h_size > 0 {
        evaluate_brier_skill_with_platt(timeline, holdout_start, h_size, platt_alpha, platt_beta)
    } else {
        None
    };

    // 4. Expected Calibration Error par déciles quantiles réels sur les paires OOF
    let mut ece = 0.0f64;
    if oof_pairs.len() >= 10 {
        oof_pairs.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.2.cmp(&b.2)));
        let n_pairs = oof_pairs.len();
        for b in 0..10 {
            let b_start = (b * n_pairs) / 10;
            let b_end = ((b + 1) * n_pairs) / 10;
            let cnt = b_end - b_start;
            if cnt > 0 {
                let mut sum_p = 0.0f64;
                let mut sum_y = 0.0f64;
                for i in b_start..b_end {
                    sum_p += oof_pairs[i].0;
                    sum_y += oof_pairs[i].1;
                }
                let w = cnt as f64 / n_pairs as f64;
                ece += w * ((sum_y / cnt as f64) - (sum_p / cnt as f64)).abs();
            }
        }
    }

    // 5. Lift vs aléatoire : hits moyens du top-5 divisés par l'espérance uniforme 25/90
    let mean_hits = if num_samples > 0 {
        (total_hits as f64) / (num_samples as f64)
    } else {
        0.0
    };
    let expected_hits_uniform = (NUMBERS_PER_DRAW * NUMBERS_PER_DRAW) as f64 / TOTAL_NUMBERS as f64;
    let lift_vs_random = if expected_hits_uniform > 0.0 {
        mean_hits / expected_hits_uniform
    } else {
        1.0
    };

    // 6. Block bootstrap (jackknife par blocs déterministe) : stabilité du BSS tuning
    let mut bss_samples: Vec<f64> = Vec::new();
    if compute_bootstrap {
        let ranges = validation::block_ranges(tuning_end);
        for (b_start, b_end) in ranges {
            if tuning_end.saturating_sub(b_end - b_start) < 4 {
                continue;
            }
            let sub = validation::timeline_excluding_block(timeline, b_start, b_end);
            if let Ok(sub_report) = evaluate_wf_impl(&sub, requested_window, false) {
                if sub_report.holdout_draws == 0 && sub_report.evaluated_windows > 0 {
                    bss_samples.push(sub_report.brier_skill_score);
                }
            }
        }
    }
    let (bss_mean, bss_std) = validation::block_stats(&bss_samples);

    // Indice de fiabilité empirique continue sur (0, 100) : moyenne centrée du BSS et du lift top-5
    let base_skill = (brier_skill_score * 50.0) + 50.0;
    let hit_skill = 100.0 / (1.0 + (-(lift_vs_random - 1.0)).exp());
    let eps_pct = 100.0 / (TOTAL_NUMBERS as f64);
    let reliability = (0.5 * base_skill + 0.5 * hit_skill).clamp(eps_pct, 100.0 - eps_pct);

    // Classification continue standardisée par l'erreur type de l'échantillon (Z_BSS = BSS / SE)
    let bss_se = (1.0 / ((num_samples as f64).sqrt() * (TOTAL_NUMBERS as f64).sqrt())).max(1e-4);
    let z_bss = brier_skill_score / bss_se;
    let p_high = 1.0 / (1.0 + (-(z_bss - 2.0)).exp());
    let p_mid = 1.0 / (1.0 + (-(z_bss - 1.0)).exp());

    let quality_label = if p_high > 0.5 {
        "HAUTE_CALIBRATION_EMPIRIQUE".to_string()
    } else if p_mid > 0.5 {
        "CALIBRATION_STOCHASTIQUE_STABLE".to_string()
    } else {
        "DIFFUSION_EQUIPROBABLE_NEUTRE".to_string()
    };

    Ok(WalkForwardReport {
        brier_score: (mean_brier * 10000.0).round() / 10000.0,
        brier_skill_score: (brier_skill_score * 10000.0).round() / 10000.0,
        platt_alpha: (platt_alpha * 1000.0).round() / 1000.0,
        platt_beta: (platt_beta * 1000.0).round() / 1000.0,
        empirical_reliability_score: (reliability * 10.0).round() / 10.0,
        evaluated_windows: num_samples,
        log_loss: (mean_log_loss * 10000.0).round() / 10000.0,
        ece: (ece * 10000.0).round() / 10000.0,
        lift_vs_random: (lift_vs_random * 1000.0).round() / 1000.0,
        mean_hits: (mean_hits * 1000.0).round() / 1000.0,
        holdout_brier_skill_score: holdout_bss
            .map(|v| (v * 10000.0).round() / 10000.0)
            .unwrap_or(0.0),
        holdout_draws: h_size,
        block_bootstrap_bss_mean: (bss_mean * 10000.0).round() / 10000.0,
        block_bootstrap_bss_std: (bss_std * 10000.0).round() / 10000.0,
        calibration_quality_label: quality_label,
    })
}

// ═══════════════════════════════════════════════════════════════════════════
// BATCH PLATINUM WALK-FORWARD, AUTO-CALIBRATION MULTI-PROFILS & EPIGENOME OOS
// ═══════════════════════════════════════════════════════════════════════════

const NULL_EXPECTED_HITS_5_90: f64 =
    ((NUMBERS_PER_DRAW * NUMBERS_PER_DRAW) as f64) / (TOTAL_NUMBERS as f64);
const NULL_GE2_PROB_5_90: f64 = 0.023003;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumPresetConfig {
    pub label: String,
    pub regime_pivot: f64,
    pub forensic_gain: f64,
    pub phase_frequency: f64,
    pub shannon_entropy_filter: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchWalkForwardConfig {
    #[serde(default = "default_wf_steps")]
    pub steps: usize,
    #[serde(default = "default_regime_pivot")]
    pub regime_pivot: f64,
    #[serde(default = "default_one")]
    pub forensic_gain: f64,
    #[serde(default = "default_one")]
    pub phase_frequency: f64,
    #[serde(default)]
    pub shannon_entropy_filter: bool,
    #[serde(default = "default_temporal_depth")]
    pub temporal_depth: usize,
    #[serde(default)]
    pub prior_weights_25: Vec<f64>,
}

fn default_wf_steps() -> usize {
    8
}
fn default_regime_pivot() -> f64 {
    0.80
}
fn default_one() -> f64 {
    1.0
}
fn default_temporal_depth() -> usize {
    100
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchScenarioStat {
    pub id: String,
    pub name: String,
    pub mean_hits: f64,
    pub expected_hits: f64,
    pub ge2_count: usize,
    pub ge2_rate: f64,
    pub null_ge2_rate: f64,
    pub total_hits: usize,
    pub p_value: Option<f64>,
    pub q_value: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchStepDetail {
    pub step_index: usize,
    pub draw_date: String,
    pub actual_winners: Vec<u8>,
    pub scenario_hits: std::collections::BTreeMap<String, usize>,
    pub consensus_hits: usize,
    pub best_scenario_hits: usize,
    pub best_scenario_id: String,
    pub brier_score: f64,
    pub distinct_portfolio_balls: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchConsensusStats {
    pub mean_hits: f64,
    pub expected_hits: f64,
    pub ge2_count: usize,
    pub ge2_rate: f64,
    pub total_hits: usize,
    pub lift_ratio: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchUnionStats {
    pub ge2_count: usize,
    pub ge2_rate: f64,
    pub avg_distinct_coverage: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchWalkForwardResult {
    pub draw_name: String,
    pub trials: usize,
    pub scenarios_stats: std::collections::BTreeMap<String, PlatinumBatchScenarioStat>,
    pub consensus_stats: PlatinumBatchConsensusStats,
    pub portfolio_union_stats: PlatinumBatchUnionStats,
    pub brier_score: f64,
    pub null_brier_score: f64,
    pub brier_skill_pct: f64,
    pub best_scenario: String,
    pub details: Vec<PlatinumBatchStepDetail>,
    pub engine_mode: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchAutoCalibrateConfig {
    #[serde(default = "default_cal_folds")]
    pub folds: usize,
    #[serde(default = "default_temporal_depth")]
    pub temporal_depth: usize,
    #[serde(default)]
    pub prior_weights_25: Vec<f64>,
    #[serde(default)]
    pub candidates: Vec<PlatinumPresetConfig>,
}

fn default_cal_folds() -> usize {
    6
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumPresetUserOptions {
    pub regime_pivot: f64,
    pub forensic_gain: f64,
    pub phase_frequency: f64,
    pub shannon_entropy_filter: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchCandidateResult {
    pub label: String,
    pub options: PlatinumPresetUserOptions,
    pub brier_score: f64,
    pub brier_skill_pct: f64,
    pub consensus_mean_hits: f64,
    pub portfolio_ge2_rate: f64,
    pub objective_score: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatinumBatchAutoCalibrateReport {
    pub draw_name: String,
    pub folds_evaluated: usize,
    pub baseline_score: f64,
    pub best_candidate: PlatinumBatchCandidateResult,
    pub candidates: Vec<PlatinumBatchCandidateResult>,
    pub improved_vs_baseline: bool,
    pub engine_mode: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpigenomeBatchConfig {
    #[serde(default = "default_wf_steps")]
    pub max_steps: usize,
    #[serde(default)]
    pub prior_weights_25: Vec<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpigenomeBatchStepSummary {
    pub step_index: usize,
    pub draw_timestamp: u64,
    pub hits_top5: usize,
    pub hits_top10: usize,
    pub brier_score: f64,
    pub log_loss: f64,
    pub best_tau_epi: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpigenomeBatchWalkForwardResult {
    pub draw_name: String,
    pub evaluated_draws_count: usize,
    pub mean_hits_top5: f64,
    pub mean_hits_top10: f64,
    pub at_least_one_hit_rate: f64,
    pub mean_brier_epi: f64,
    pub mean_brier_h0: f64,
    pub brier_skill_vs_h0: f64,
    pub mean_log_loss_epi: f64,
    pub mean_log_loss_h0: f64,
    pub calibrated_mean_tau: f64,
    pub steps: Vec<EpigenomeBatchStepSummary>,
    pub engine_mode: String,
}

fn log_gamma_approx(x: f64) -> f64 {
    // Lanczos approximation exact to ~15 digits for x > 0
    const COEFFS: [f64; 9] = [
        0.99999999999980993,
        676.5203681218851,
        -1259.1392167224028,
        771.32342877765313,
        -176.61502916214059,
        12.507343278686905,
        -0.13857109526572012,
        9.9843695780195716e-6,
        1.5056327351493116e-7,
    ];
    if x < 0.5 {
        let s = (std::f64::consts::PI * x).sin().abs().max(1e-30);
        return std::f64::consts::PI.ln() - s.ln() - log_gamma_approx(1.0 - x);
    }
    let z = x - 1.0;
    let mut sum = COEFFS[0];
    for (i, &c) in COEFFS.iter().enumerate().skip(1) {
        sum += c / (z + i as f64);
    }
    let t = z + 7.5;
    0.5 * (std::f64::consts::TAU).ln() + (z + 0.5) * t.ln() - t + sum.ln()
}

fn binomial_upper_tail_rust(k: usize, n: usize, p: f64) -> f64 {
    if k == 0 {
        return 1.0;
    }
    if k > n || p <= 0.0 {
        return 0.0;
    }
    if p >= 1.0 {
        return 1.0;
    }
    let log_n_fac = log_gamma_approx((n + 1) as f64);
    let log_p = p.ln();
    let log_1mp = (1.0 - p).ln();
    let mut tail = 0.0f64;
    for i in k..=n {
        let log_choose =
            log_n_fac - log_gamma_approx((i + 1) as f64) - log_gamma_approx((n - i + 1) as f64);
        let log_pmf = log_choose + (i as f64) * log_p + ((n - i) as f64) * log_1mp;
        tail += log_pmf.exp();
    }
    tail.clamp(0.0, 1.0)
}

fn benjamini_hochberg_rust(raw: &[(&str, f64)]) -> std::collections::BTreeMap<String, f64> {
    let m = raw.len();
    let mut out = std::collections::BTreeMap::new();
    if m == 0 {
        return out;
    }
    let mut indexed: Vec<(String, f64)> = raw
        .iter()
        .map(|&(id, p)| (id.to_string(), p.clamp(0.0, 1.0)))
        .collect();
    indexed.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

    let mut adjusted = vec![1.0f64; m];
    let mut min_q = 1.0f64;
    for idx in (0..m).rev() {
        let rank = (idx + 1) as f64;
        let q = (indexed[idx].1 * (m as f64) / rank).min(min_q).clamp(0.0, 1.0);
        min_q = q;
        adjusted[idx] = q;
    }
    for (idx, (id, _)) in indexed.into_iter().enumerate() {
        out.insert(id, adjusted[idx]);
    }
    out
}

fn standardize_91_z_sigmoid(vec: &[f64; TOTAL_NUMBERS + 1]) -> [f64; TOTAL_NUMBERS + 1] {
    let mut sum = 0.0f64;
    for n in 1..=TOTAL_NUMBERS {
        sum += vec[n];
    }
    let mean = sum / (TOTAL_NUMBERS as f64);
    let mut var = 0.0f64;
    for n in 1..=TOTAL_NUMBERS {
        let d = vec[n] - mean;
        var += d * d;
    }
    let std = (var / (TOTAL_NUMBERS as f64)).sqrt();
    let inv_std = if std > 1e-12 { 1.0 / std } else { 1.0 };
    let mut out = [0.0f64; TOTAL_NUMBERS + 1];
    for n in 1..=TOTAL_NUMBERS {
        let z = ((vec[n] - mean) * inv_std).clamp(-20.0, 20.0);
        out[n] = (1.0 / (1.0 + (-z).exp())) * 100.0;
    }
    out
}

fn normalize_max_100(vec: &mut [f64; TOTAL_NUMBERS + 1]) {
    let mut max_v = 0.0f64;
    for n in 1..=TOTAL_NUMBERS {
        if vec[n] > max_v {
            max_v = vec[n];
        }
    }
    if max_v > 1e-12 {
        let scale = 100.0 / max_v;
        for n in 1..=TOTAL_NUMBERS {
            vec[n] *= scale;
        }
    }
}

fn optimize_scenario_combo_fast(
    vector: &[f64; TOTAL_NUMBERS + 1],
    last_draw: &[u8],
    used_counts: &[f64; TOTAL_NUMBERS + 1],
    repulsion_gain: f64,
    structural_strictness: f64,
) -> Vec<u8> {
    let mut sum = 0.0f64;
    for n in 1..=TOTAL_NUMBERS {
        sum += vector[n];
    }
    let vec_mean = sum / (TOTAL_NUMBERS as f64);
    let mut var = 0.0f64;
    for n in 1..=TOTAL_NUMBERS {
        let d = vector[n] - vec_mean;
        var += d * d;
    }
    let vec_std = (var / (TOTAL_NUMBERS as f64)).sqrt();
    let inv_std = if vec_std > 1e-9 { 1.0 / vec_std } else { 1.0 };

    let mut ranked: Vec<(u8, f64)> = Vec::with_capacity(TOTAL_NUMBERS);
    for n in 1..=TOTAL_NUMBERS {
        let v = vector[n];
        if v > 0.0 {
            let z = (v - vec_mean) * inv_std;
            let rep = repulsion_gain * used_counts[n];
            ranked.push((n as u8, z - rep * 0.35));
        }
    }
    if ranked.is_empty() {
        return vec![1, 2, 3, 4, 5];
    }
    ranked.sort_by(|a, b| {
        if (b.1 - a.1).abs() > 1e-9 {
            b.1.total_cmp(&a.1)
        } else {
            let ha = (a.0 as u32).wrapping_mul(2_654_435_761);
            let hb = (b.0 as u32).wrapping_mul(2_654_435_761);
            hb.cmp(&ha)
        }
    });

    let pool_size = ranked
        .len()
        .min((((TOTAL_NUMBERS * NUMBERS_PER_DRAW) as f64).sqrt() * std::f64::consts::SQRT_2).round() as usize)
        .max(NUMBERS_PER_DRAW);
    let search_pool: Vec<u8> = ranked.iter().take(pool_size).map(|x| x.0).collect();

    let mut last_mask = [false; TOTAL_NUMBERS + 1];
    let mut last_len = 0usize;
    for &lw in last_draw {
        let idx = lw as usize;
        if (1..=TOTAL_NUMBERS).contains(&idx) && !last_mask[idx] {
            last_mask[idx] = true;
            last_len += 1;
        }
    }

    let p0 = (NUMBERS_PER_DRAW as f64) / (TOTAL_NUMBERS as f64);
    let expected_sum = (NUMBERS_PER_DRAW * (TOTAL_NUMBERS + 1)) as f64 * 0.5;
    let sum_std = ((((NUMBERS_PER_DRAW as f64) * ((TOTAL_NUMBERS * TOTAL_NUMBERS - 1) as f64) / 12.0)
        * (1.0 - (NUMBERS_PER_DRAW as f64) / (TOTAL_NUMBERS as f64)))
        .sqrt())
    .max(1.0);

    let eval_combo = |combo: &[u8]| -> f64 {
        let len = combo.len();
        if len == 0 {
            return f64::NEG_INFINITY;
        }
        let mut z_sum = 0.0f64;
        let mut rep_sum = 0.0f64;
        let mut evens = 0usize;
        let mut overlap_last = 0usize;
        let mut dec_counts = [0u8; 10];
        let mut sum_n = 0usize;
        for &b in combo {
            let n = b as usize;
            z_sum += (vector[n] - vec_mean) * inv_std;
            rep_sum += used_counts[n];
            if (n & 1) == 0 {
                evens += 1;
            }
            if last_mask[n] {
                overlap_last += 1;
            }
            dec_counts[(n / 10).min(9)] += 1;
            sum_n += n;
        }
        let len_f = len as f64;
        let profile_term = (z_sum / len_f) * 6.0;
        let repulsion_term = (rep_sum / len_f) * repulsion_gain * 1.4;

        let mut repetition_penalty = 0.0f64;
        if last_len > 0 {
            let exp_int = (len_f * (NUMBERS_PER_DRAW as f64)) / (TOTAL_NUMBERS as f64);
            let var_int =
                len_f * p0 * (1.0 - p0) * ((TOTAL_NUMBERS - NUMBERS_PER_DRAW) as f64 / (TOTAL_NUMBERS - 1) as f64);
            let z_int = ((overlap_last as f64) - exp_int).max(0.0) / var_int.max(1e-6).sqrt();
            repetition_penalty = (z_int * z_int).min(4.0) * 0.45;
        }

        let std_evens = (len_f * 0.25).sqrt().max(0.5);
        let z_evens = ((evens as f64) - len_f * 0.5) / std_evens;
        let parity_penalty = (z_evens * z_evens).min(3.5) * 0.35;

        let max_dec = dec_counts.iter().copied().max().unwrap_or(0) as f64;
        let exp_dec = len_f / 10.0;
        let std_dec = (len_f * 0.09).sqrt().max(0.3);
        let z_dec = (max_dec - exp_dec).max(0.0) / std_dec;
        let decade_penalty = (z_dec * z_dec).min(4.0) * 0.35;

        let sum_penalty = if len == NUMBERS_PER_DRAW {
            let z_sum_struct = ((sum_n as f64) - expected_sum).abs() / sum_std;
            (z_sum_struct * z_sum_struct).min(3.0) * 0.25
        } else {
            0.0
        };

        profile_term - repulsion_term - repetition_penalty - structural_strictness * (parity_penalty + decade_penalty + sum_penalty)
    };

    let mut picked: Vec<u8> = Vec::with_capacity(NUMBERS_PER_DRAW);
    while picked.len() < NUMBERS_PER_DRAW && picked.len() < search_pool.len() {
        let mut best_cand = 0u8;
        let mut best_obj = f64::NEG_INFINITY;
        for &cand in &search_pool {
            if picked.contains(&cand) {
                continue;
            }
            let mut trial = picked.clone();
            trial.push(cand);
            let obj = eval_combo(&trial);
            if obj > best_obj + 1e-9 {
                best_obj = obj;
                best_cand = cand;
            }
        }
        if best_cand == 0 {
            break;
        }
        picked.push(best_cand);
    }

    let mut best_combo = picked;
    let mut best_obj = eval_combo(&best_combo);
    for _ in 0..2 {
        let mut improved = false;
        for slot in 0..best_combo.len() {
            let orig = best_combo[slot];
            for &cand in &search_pool {
                if cand != orig && best_combo.contains(&cand) {
                    continue;
                }
                if cand == orig {
                    continue;
                }
                let mut trial = best_combo.clone();
                trial[slot] = cand;
                let trial_obj = eval_combo(&trial);
                if trial_obj > best_obj + 1e-9 {
                    best_combo = trial;
                    best_obj = trial_obj;
                    improved = true;
                    break;
                }
            }
        }
        if !improved {
            break;
        }
    }

    best_combo.sort_unstable();
    best_combo
}

/// Évalue en lot un Walk-Forward Platinum OOS strict sur la `DrawTimeline` en RAM Rust.
/// `timeline.history` doit être trié chronologiquement croissant (`0..t` = passé, `t` = cible).
pub fn evaluate_platinum_walk_forward_batch(
    timeline: &DrawTimeline,
    config: &PlatinumBatchWalkForwardConfig,
) -> Result<PlatinumBatchWalkForwardResult, String> {
    let total_draws = timeline.history.len();
    if total_draws < 15 {
        return Err("Dataset insuffisant pour un Walk-Forward OOS Platinum (min. 15 tirages requis).".to_string());
    }

    let max_possible_trials = total_draws.saturating_sub(10).max(1);
    let trials_count = config.steps.clamp(1, max_possible_trials);

    let canonical_upper = canonicalize_draw_name(&timeline.draw_name);
    let no_machine = is_draw_without_machine(&canonical_upper);

    let scenario_ids = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
    let scenario_names = [
        "Alpha Core",
        "Beta Flow",
        "Gamma Burst",
        "Delta Convergence",
        "Epsilon Forensic",
        "Zeta Adversarial",
    ];
    let mut total_hits_acc = [0usize; 6];
    let mut ge2_acc = [0usize; 6];

    let mut consensus_total_hits = 0usize;
    let mut consensus_ge2 = 0usize;
    let mut portfolio_ge2 = 0usize;
    let mut brier_sum = 0.0f64;
    let mut coverage_sum = 0usize;
    let mut details: Vec<PlatinumBatchStepDetail> = Vec::with_capacity(trials_count);

    let pivot = config.regime_pivot.clamp(0.60, 0.95);
    let forensic_gain = config.forensic_gain.clamp(0.1, 3.0);
    let phase_freq = config.phase_frequency.clamp(0.2, 2.0);
    let t0 = (TOTAL_NUMBERS as f64) / (NUMBERS_PER_DRAW as f64);

    // Parcours causal : plus ancien pas d'évaluation jusqu'au dernier tirage disponible
    let start_t = total_draws - trials_count;
    for (step_zero, target_idx) in (start_t..total_draws).enumerate() {
        let train_slice = &timeline.history[..target_idx];
        let effective_train_start = if config.temporal_depth > 0 && train_slice.len() > config.temporal_depth {
            train_slice.len() - config.temporal_depth
        } else {
            0
        };
        let used_train = &train_slice[effective_train_start..];
        let n_train = used_train.len();

        let mut flat_winners = Vec::with_capacity(n_train * NUMBERS_PER_DRAW);
        let mut flat_machine = Vec::with_capacity(n_train * NUMBERS_PER_DRAW);
        let mut has_any_machine = false;
        let mut gaps = [n_train as u32; TOTAL_NUMBERS + 1];
        let mut seen_gap = [false; TOTAL_NUMBERS + 1];

        for (rev_idx, d) in used_train.iter().rev().enumerate() {
            flat_winners.extend_from_slice(&d.winners);
            flat_machine.extend_from_slice(&d.machine);
            for &w in &d.winners {
                let b = w as usize;
                if (1..=TOTAL_NUMBERS).contains(&b) && !seen_gap[b] {
                    gaps[b] = rev_idx as u32;
                    seen_gap[b] = true;
                }
            }
            if !has_any_machine
                && !no_machine
                && d.machine.iter().any(|&m| m >= 1 && (m as usize) <= TOTAL_NUMBERS)
            {
                has_any_machine = true;
            }
        }

        let pipe = crate::prediction_pipeline::run_native_25_gene_prediction_pipeline(
            &flat_winners,
            &flat_machine,
            n_train,
            &config.prior_weights_25,
            has_any_machine,
        );

        let pipe_scores = pipe.scores();
        let mat = pipe.gene_matrix_flat();
        let applied_w = pipe.applied_weights();
        let hurst = pipe.hurst_exponent;
        let entropy_norm = pipe.shannon_entropy;

        // Probabilités continues de régime dérivées de (H, entropy)
        let se_h = (1.0 / (n_train as f64).sqrt()).clamp(1e-3, 0.25);
        let z_h = (hurst - 0.5) / se_h;
        let p_chaotic = 1.0 / (1.0 + (-((entropy_norm - pivot) * 8.0)).exp());
        let p_stable = (1.0 - p_chaotic) * (1.0 / (1.0 + (z_h.abs() - 1.0).exp()));
        let p_transition = (1.0 - p_chaotic - p_stable).max(0.0);

        let mut consensus = [0.0f64; TOTAL_NUMBERS + 1];
        for b in 1..=TOTAL_NUMBERS {
            let mut val = pipe_scores.get(b).copied().unwrap_or(0.0);
            if config.shannon_entropy_filter {
                let damp = 1.0 - 0.25 * entropy_norm;
                val *= damp + (1.0 - damp) * (val / ((NUMBERS_PER_DRAW as f64) / (TOTAL_NUMBERS as f64))).tanh();
            }
            consensus[b] = val.max(1e-9);
        }
        crate::scoring::project_to_marginal_simplex(&mut consensus, NUMBERS_PER_DRAW as f64);

        let gene_col = |gene_idx: usize| -> [f64; TOTAL_NUMBERS + 1] {
            let mut col = [0.0f64; TOTAL_NUMBERS + 1];
            for b in 1..=TOTAL_NUMBERS {
                let raw = mat.get((b - 1) * CANONICAL_GENE_COUNT + gene_idx).copied().unwrap_or(0.5);
                col[b] = raw;
            }
            standardize_91_z_sigmoid(&col)
        };

        let std_freq = gene_col(0);
        let std_gap = gene_col(1);
        let std_spectral = gene_col(2);
        let std_markov = gene_col(3);
        let std_bayes = gene_col(4);
        let std_mom = gene_col(5);
        let std_aff = gene_col(6);
        let std_spatial = gene_col(7);
        let std_temporal = gene_col(8);
        let std_fractal = gene_col(9);
        let std_shadow = gene_col(10);
        let std_network = gene_col(11);
        let std_echo = gene_col(12);
        let std_gap_pat = gene_col(15);
        let std_seq_pat = gene_col(16);
        let std_cadence = gene_col(17);
        let std_trend = gene_col(18);
        let std_res = gene_col(23);

        let mut cons_100 = consensus;
        normalize_max_100(&mut cons_100);

        let mut survival_100 = [0.0f64; TOTAL_NUMBERS + 1];
        for b in 1..=TOTAL_NUMBERS {
            let g = gaps[b] as f64;
            let hazard = 1.0 - (1.0 - (NUMBERS_PER_DRAW as f64) / (TOTAL_NUMBERS as f64)).powf(g);
            survival_100[b] = hazard * 100.0;
        }

        let mut vec_alpha = [0.0f64; TOTAL_NUMBERS + 1];
        let mut vec_beta = [0.0f64; TOTAL_NUMBERS + 1];
        let mut vec_gamma = [0.0f64; TOTAL_NUMBERS + 1];
        let mut vec_delta = [0.0f64; TOTAL_NUMBERS + 1];
        let mut vec_epsilon = [0.0f64; TOTAL_NUMBERS + 1];
        let mut vec_zeta = [0.0f64; TOTAL_NUMBERS + 1];

        let beta_share = (0.35 + 0.30 * p_stable).clamp(0.25, 0.72);
        let gamma_share = (0.35 + 0.30 * (p_transition + p_chaotic)).clamp(0.25, 0.75);
        let delta_share = (0.35 + 0.25 * (p_stable + 0.5 * p_transition)).clamp(0.28, 0.72);
        let eps_blend = ((forensic_gain / (TOTAL_NUMBERS as f64).sqrt()).tanh() * 0.55).clamp(0.05, 0.65);

        let mut raw_orth = [0.0f64; TOTAL_NUMBERS + 1];
        for b in 1..=TOTAL_NUMBERS {
            raw_orth[b] = ((std_spectral[b] + std_fractal[b] + std_spatial[b]) / 3.0)
                - ((std_freq[b] + std_markov[b]) * 0.5);
        }
        let std_orth = standardize_91_z_sigmoid(&raw_orth);
        let mean_c: f64 = cons_100[1..=TOTAL_NUMBERS].iter().sum::<f64>() / (TOTAL_NUMBERS as f64);
        let var_c: f64 = cons_100[1..=TOTAL_NUMBERS]
            .iter()
            .map(|&v| (v - mean_c) * (v - mean_c))
            .sum::<f64>()
            / (TOTAL_NUMBERS as f64);
        let std_c = var_c.sqrt().max(1.0);
        let inv_temp_beta = (1.0 / std_c) * (1.0 + (2.5 * (entropy_norm - 0.5)).tanh());
        let chaos_gain = 0.75 + 0.50 * p_chaotic;
        let entropy_mod = 1.0 + (2.0 * (entropy_norm - 0.40).max(0.0)).tanh();

        for b in 1..=TOTAL_NUMBERS {
            let core_align = 0.45 * std_bayes[b] + 0.35 * std_network[b] + 0.20 * std_freq[b];
            vec_alpha[b] = cons_100[b] * (0.65 + 0.25 * pivot) + core_align * (0.35 - 0.15 * pivot);

            let flow_g = 0.35 * std_markov[b] + 0.30 * std_aff[b] + 0.20 * std_shadow[b] + 0.15 * std_res[b];
            vec_beta[b] = cons_100[b] * (1.0 - beta_share) + flow_g * beta_share;

            let kinetic_g = 0.40 * std_mom[b] + 0.35 * std_trend[b] + 0.25 * std_temporal[b];
            vec_gamma[b] = cons_100[b] * (1.0 - gamma_share) + kinetic_g * gamma_share;

            let delta_g = 0.34 * std_gap[b] + 0.32 * survival_100[b] + 0.18 * std_cadence[b] + 0.16 * std_gap_pat[b];
            vec_delta[b] = cons_100[b] * (1.0 - delta_share) + delta_g * delta_share;

            let eps_g = 0.25 * std_fractal[b] + 0.25 * std_echo[b] + 0.25 * std_seq_pat[b] + 0.25 * std_bayes[b];
            vec_epsilon[b] = cons_100[b] * (1.0 - eps_blend) + eps_g * eps_blend;

            let z_cons = (cons_100[b] - mean_c) / std_c;
            let boltz = (1.0 / (1.0 + (inv_temp_beta * z_cons * (1.0 - 0.4 * entropy_norm)).clamp(-20.0, 20.0).exp()))
                * entropy_mod;
            let gap_f = gaps[b] as f64;
            let damp_phase = (gap_f / t0) * std::f64::consts::PI * phase_freq;
            let harm_zeta = (-entropy_norm * (gap_f / t0)).clamp(-30.0, 0.0).exp()
                * (1.0 + damp_phase.cos())
                * 0.5;
            vec_zeta[b] = ((boltz * chaos_gain + std_orth[b] / 100.0 + std_gap[b] / 100.0 + std_shadow[b] / 100.0 + harm_zeta)
                / 5.0)
                * 100.0;
        }

        normalize_max_100(&mut vec_alpha);
        normalize_max_100(&mut vec_beta);
        normalize_max_100(&mut vec_gamma);
        normalize_max_100(&mut vec_delta);
        normalize_max_100(&mut vec_epsilon);
        normalize_max_100(&mut vec_zeta);

        let last_winners = used_train
            .last()
            .map(|d| d.winners.to_vec())
            .unwrap_or_default();
        let rep_gain = (0.25 + 0.55 * (1.0 - entropy_norm)) * 0.45 * phase_freq;
        let mut used_portfolio = [0.0f64; TOTAL_NUMBERS + 1];

        let mut pick_and_register = |vec: &[f64; TOTAL_NUMBERS + 1], strictness: f64, weight_mark: f64| -> Vec<u8> {
            let combo = optimize_scenario_combo_fast(vec, &last_winners, &used_portfolio, rep_gain, strictness);
            for &num in &combo {
                used_portfolio[num as usize] += weight_mark;
            }
            combo
        };

        let scen_combos = [
            pick_and_register(&vec_alpha, 1.0, 1.0),
            pick_and_register(&vec_beta, 0.95, 0.9),
            pick_and_register(&vec_gamma, 0.9, 0.85),
            pick_and_register(&vec_delta, 1.05, 0.85),
            pick_and_register(&vec_epsilon, 1.0, 0.75),
            pick_and_register(&vec_zeta, 0.8, 0.0),
        ];

        // Évaluation stricte contre le tirage cible `timeline.history[target_idx]`
        let target = &timeline.history[target_idx];
        let mut step_brier = 0.0f64;
        for b in 1..=TOTAL_NUMBERS {
            let p = consensus[b].clamp(0.0, 1.0);
            let y = if target.contains_number(b as u8) { 1.0 } else { 0.0 };
            let err = p - y;
            step_brier += err * err;
        }
        step_brier /= TOTAL_NUMBERS as f64;
        brier_sum += step_brier;

        let mut ranked_c: Vec<(u8, f64)> = (1..=TOTAL_NUMBERS as u8)
            .map(|b| (b, consensus[b as usize]))
            .collect();
        ranked_c.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let c_hits = ranked_c
            .iter()
            .take(NUMBERS_PER_DRAW)
            .filter(|(b, _)| target.contains_number(*b))
            .count();
        consensus_total_hits += c_hits;
        if c_hits >= 2 {
            consensus_ge2 += 1;
        }

        let mut step_hits_map = std::collections::BTreeMap::new();
        let mut distinct_mask: u128 = 0;
        let mut best_hits_step = 0usize;
        let mut best_id_step = "alpha".to_string();

        for (s_idx, combo) in scen_combos.iter().enumerate() {
            let mut hits = 0usize;
            for &num in combo {
                if (1..=TOTAL_NUMBERS as u8).contains(&num) {
                    distinct_mask |= 1u128 << num;
                    if target.contains_number(num) {
                        hits += 1;
                    }
                }
            }
            let sid = scenario_ids[s_idx];
            step_hits_map.insert(sid.to_string(), hits);
            total_hits_acc[s_idx] += hits;
            if hits >= 2 {
                ge2_acc[s_idx] += 1;
            }
            if hits > best_hits_step || (s_idx == 0 && best_hits_step == 0) {
                best_hits_step = hits;
                best_id_step = sid.to_string();
            }
        }

        if best_hits_step >= 2 {
            portfolio_ge2 += 1;
        }
        let distinct_balls = distinct_mask.count_ones() as usize;
        coverage_sum += distinct_balls;

        details.push(PlatinumBatchStepDetail {
            step_index: step_zero + 1,
            draw_date: format!("posix:{}", target.timestamp),
            actual_winners: target.winners.to_vec(),
            scenario_hits: step_hits_map,
            consensus_hits: c_hits,
            best_scenario_hits: best_hits_step,
            best_scenario_id: best_id_step,
            brier_score: (step_brier * 100000.0).round() / 100000.0,
            distinct_portfolio_balls: distinct_balls,
        });

        let _ = applied_w;
    }

    let raw_p: Vec<(&str, f64)> = (0..6)
        .map(|i| {
            (
                scenario_ids[i],
                binomial_upper_tail_rust(ge2_acc[i], trials_count, NULL_GE2_PROB_5_90),
            )
        })
        .collect();
    let q_map = benjamini_hochberg_rust(&raw_p);

    let mut scenarios_stats = std::collections::BTreeMap::new();
    let mut max_total_hits = -1isize;
    let mut best_scenario_name = scenario_names[0].to_string();

    for i in 0..6 {
        let sid = scenario_ids[i];
        let sname = scenario_names[i];
        let mean_hits = (total_hits_acc[i] as f64) / (trials_count as f64);
        let p_val = raw_p[i].1;
        let q_val = q_map.get(sid).copied().unwrap_or(p_val);

        if (total_hits_acc[i] as isize) > max_total_hits {
            max_total_hits = total_hits_acc[i] as isize;
            best_scenario_name = sname.to_string();
        }

        scenarios_stats.insert(
            sid.to_string(),
            PlatinumBatchScenarioStat {
                id: sid.to_string(),
                name: sname.to_string(),
                mean_hits: (mean_hits * 100.0).round() / 100.0,
                expected_hits: (NULL_EXPECTED_HITS_5_90 * 100.0).round() / 100.0,
                ge2_count: ge2_acc[i],
                ge2_rate: (((ge2_acc[i] as f64) / (trials_count as f64)) * 1000.0).round() / 10.0,
                null_ge2_rate: ((NULL_GE2_PROB_5_90 * 10000.0).round()) / 100.0,
                total_hits: total_hits_acc[i],
                p_value: Some((p_val * 10000.0).round() / 10000.0),
                q_value: Some((q_val * 10000.0).round() / 10000.0),
            },
        );
    }

    let mean_brier = brier_sum / (trials_count as f64);
    let brier_skill_pct = ((UNIFORM_BRIER_REFERENCE - mean_brier) / UNIFORM_BRIER_REFERENCE) * 100.0;
    let consensus_mean_hits = (consensus_total_hits as f64) / (trials_count as f64);

    Ok(PlatinumBatchWalkForwardResult {
        draw_name: timeline.draw_name.clone(),
        trials: trials_count,
        scenarios_stats,
        consensus_stats: PlatinumBatchConsensusStats {
            mean_hits: (consensus_mean_hits * 100.0).round() / 100.0,
            expected_hits: (NULL_EXPECTED_HITS_5_90 * 100.0).round() / 100.0,
            ge2_count: consensus_ge2,
            ge2_rate: (((consensus_ge2 as f64) / (trials_count as f64)) * 1000.0).round() / 10.0,
            total_hits: consensus_total_hits,
            lift_ratio: ((consensus_mean_hits / NULL_EXPECTED_HITS_5_90) * 100.0).round() / 100.0,
        },
        portfolio_union_stats: PlatinumBatchUnionStats {
            ge2_count: portfolio_ge2,
            ge2_rate: (((portfolio_ge2 as f64) / (trials_count as f64)) * 1000.0).round() / 10.0,
            avg_distinct_coverage: (((coverage_sum as f64) / (trials_count as f64)) * 10.0).round()
                / 10.0,
        },
        brier_score: (mean_brier * 100000.0).round() / 100000.0,
        null_brier_score: (UNIFORM_BRIER_REFERENCE * 100000.0).round() / 100000.0,
        brier_skill_pct: (brier_skill_pct * 100.0).round() / 100.0,
        best_scenario: best_scenario_name,
        details,
        engine_mode: "RUST_WASM_BATCH".to_string(),
    })
}

/// Auto-calibrateur OOS multi-profils en une passe sur le store Rust en mémoire.
pub fn auto_calibrate_platinum_batch(
    timeline: &DrawTimeline,
    config: &PlatinumBatchAutoCalibrateConfig,
) -> Result<PlatinumBatchAutoCalibrateReport, String> {
    let total_draws = timeline.history.len();
    if total_draws < 16 {
        return Err("Dataset insuffisant pour l'auto-calibration OOS (min. 16 tirages requis).".to_string());
    }

    let folds_evaluated = config.folds.clamp(3, total_draws.saturating_sub(10).max(3));

    let presets: Vec<PlatinumPresetConfig> = if config.candidates.is_empty() {
        vec![
            PlatinumPresetConfig {
                label: "Canonique Équilibré".to_string(),
                regime_pivot: 0.80,
                forensic_gain: 1.0,
                phase_frequency: 1.0,
                shannon_entropy_filter: false,
            },
            PlatinumPresetConfig {
                label: "Débruitage Shannon".to_string(),
                regime_pivot: 0.78,
                forensic_gain: 1.0,
                phase_frequency: 1.1,
                shannon_entropy_filter: true,
            },
            PlatinumPresetConfig {
                label: "Dispersion Orbitale Haute".to_string(),
                regime_pivot: 0.82,
                forensic_gain: 1.2,
                phase_frequency: 1.5,
                shannon_entropy_filter: false,
            },
            PlatinumPresetConfig {
                label: "Autopsie Renforcée".to_string(),
                regime_pivot: 0.76,
                forensic_gain: 1.8,
                phase_frequency: 1.2,
                shannon_entropy_filter: true,
            },
            PlatinumPresetConfig {
                label: "Conservateur Pivot Bas".to_string(),
                regime_pivot: 0.70,
                forensic_gain: 0.6,
                phase_frequency: 0.8,
                shannon_entropy_filter: false,
            },
        ]
    } else {
        config.candidates.clone()
    };

    let mut unique_presets: Vec<PlatinumPresetConfig> = Vec::with_capacity(presets.len());
    let mut seen_keys = std::collections::HashSet::new();
    for p in presets {
        let key = format!(
            "{:.2}_{:.1}_{:.1}_{}",
            p.regime_pivot, p.forensic_gain, p.phase_frequency, p.shannon_entropy_filter
        );
        if seen_keys.insert(key) {
            unique_presets.push(p);
        }
    }

    let mut results: Vec<PlatinumBatchCandidateResult> = Vec::with_capacity(unique_presets.len());
    for preset in &unique_presets {
        let wf_cfg = PlatinumBatchWalkForwardConfig {
            steps: folds_evaluated,
            regime_pivot: preset.regime_pivot,
            forensic_gain: preset.forensic_gain,
            phase_frequency: preset.phase_frequency,
            shannon_entropy_filter: preset.shannon_entropy_filter,
            temporal_depth: config.temporal_depth,
            prior_weights_25: config.prior_weights_25.clone(),
        };
        let eval = evaluate_platinum_walk_forward_batch(timeline, &wf_cfg)?;
        let objective = eval.brier_skill_pct * 1.5
            + (eval.consensus_stats.mean_hits - NULL_EXPECTED_HITS_5_90) * 12.0
            + eval.portfolio_union_stats.ge2_rate * 0.08;

        results.push(PlatinumBatchCandidateResult {
            label: preset.label.clone(),
            options: PlatinumPresetUserOptions {
                regime_pivot: preset.regime_pivot,
                forensic_gain: preset.forensic_gain,
                phase_frequency: preset.phase_frequency,
                shannon_entropy_filter: preset.shannon_entropy_filter,
            },
            brier_score: eval.brier_score,
            brier_skill_pct: eval.brier_skill_pct,
            consensus_mean_hits: eval.consensus_stats.mean_hits,
            portfolio_ge2_rate: eval.portfolio_union_stats.ge2_rate,
            objective_score: (objective * 1000.0).round() / 1000.0,
        });
    }

    let baseline_score = results.first().map(|c| c.objective_score).unwrap_or(0.0);
    results.sort_by(|a, b| {
        b.objective_score
            .total_cmp(&a.objective_score)
            .then_with(|| a.label.cmp(&b.label))
    });
    let best = results
        .first()
        .cloned()
        .ok_or_else(|| "Aucun candidat calibré".to_string())?;
    let improved = best.objective_score > baseline_score + 1e-4;

    Ok(PlatinumBatchAutoCalibrateReport {
        draw_name: timeline.draw_name.clone(),
        folds_evaluated,
        baseline_score,
        best_candidate: best,
        candidates: results,
        improved_vs_baseline: improved,
        engine_mode: "RUST_WASM_BATCH".to_string(),
    })
}

/// Évalue la boucle EpiGenome-SQ Walk-Forward OOS en lot directement sur `DrawTimeline` en RAM Rust.
pub fn evaluate_epigenome_walk_forward_batch(
    timeline: &DrawTimeline,
    config: &EpigenomeBatchConfig,
) -> Result<EpigenomeBatchWalkForwardResult, String> {
    let total = timeline.history.len();
    let min_train = ((total as f64) * 0.45).floor() as usize;
    let min_train = min_train.clamp(8, 12);
    if total < 11 || total <= min_train + 1 {
        return Err("INSUFFICIENT_DATA: minimum 11 tirages requis pour EpiGenome Walk-Forward".to_string());
    }
    let max_avail = total - min_train;
    let target_steps = if config.max_steps > 0 {
        config.max_steps.min(max_avail)
    } else {
        max_avail.min(((total as f64).sqrt().floor() as usize).clamp(3, 15))
    };

    let canonical_upper = canonicalize_draw_name(&timeline.draw_name);
    let no_machine = is_draw_without_machine(&canonical_upper);
    let p0 = (NUMBERS_PER_DRAW as f64) / (TOTAL_NUMBERS as f64);
    let h0_brier = UNIFORM_BRIER_REFERENCE;
    let h0_logloss = -(p0 * p0.ln() + (1.0 - p0) * (1.0 - p0).ln());
    let tau_grid = [0.5f64, 0.75, 1.0, 1.25, 1.5, 2.0];

    let start_t = total - target_steps;
    let mut steps = Vec::with_capacity(target_steps);
    let mut sum_hits5 = 0usize;
    let mut sum_hits10 = 0usize;
    let mut at_least_one = 0usize;
    let mut sum_brier = 0.0f64;
    let mut sum_logloss = 0.0f64;
    let mut sum_tau = 0.0f64;

    let mut past_steps: Vec<(Vec<f64>, [bool; TOTAL_NUMBERS + 1])> = Vec::with_capacity(target_steps);

    for (idx, t) in (start_t..total).enumerate() {
        let train = &timeline.history[..t];
        let mut flat_w = Vec::with_capacity(train.len() * NUMBERS_PER_DRAW);
        let mut flat_m = Vec::with_capacity(train.len() * NUMBERS_PER_DRAW);
        let mut has_mac = false;
        for d in train.iter().rev() {
            flat_w.extend_from_slice(&d.winners);
            flat_m.extend_from_slice(&d.machine);
            if !has_mac
                && !no_machine
                && d.machine.iter().any(|&m| m >= 1 && (m as usize) <= TOTAL_NUMBERS)
            {
                has_mac = true;
            }
        }

        let pipe = crate::prediction_pipeline::run_native_25_gene_prediction_pipeline(
            &flat_w,
            &flat_m,
            train.len(),
            &config.prior_weights_25,
            has_mac,
        );
        let raw_scores = pipe.scores();

        // Sélection causale de la température tau sur les pas OOS précédents uniquement
        let best_tau = if past_steps.is_empty() {
            1.0
        } else {
            let mut chosen_tau = 1.0;
            let mut best_past_ll = f64::INFINITY;
            for &tau in &tau_grid {
                let mut total_ll = 0.0f64;
                for (prev_scores, prev_mask) in &past_steps {
                    let mut raw90 = Vec::with_capacity(TOTAL_NUMBERS);
                    for b in 1..=TOTAL_NUMBERS {
                        raw90.push(prev_scores.get(b).copied().unwrap_or(p0));
                    }
                    let probs = crate::epigenome::calibrate_scores_softmax_marginals(&raw90, tau);
                    for b in 1..=TOTAL_NUMBERS {
                        let p = probs[b - 1].clamp(1e-9, 1.0 - 1e-9);
                        let y = if prev_mask[b] { 1.0 } else { 0.0 };
                        total_ll += -(y * p.ln() + (1.0 - y) * (1.0 - p).ln());
                    }
                }
                if total_ll < best_past_ll {
                    best_past_ll = total_ll;
                    chosen_tau = tau;
                }
            }
            chosen_tau
        };

        let mut raw90 = Vec::with_capacity(TOTAL_NUMBERS);
        for b in 1..=TOTAL_NUMBERS {
            raw90.push(raw_scores.get(b).copied().unwrap_or(p0));
        }
        let cal_probs = crate::epigenome::calibrate_scores_softmax_marginals(&raw90, best_tau);

        let target = &timeline.history[t];
        let mut target_mask = [false; TOTAL_NUMBERS + 1];
        for &w in &target.winners {
            let b = w as usize;
            if (1..=TOTAL_NUMBERS).contains(&b) {
                target_mask[b] = true;
            }
        }

        let mut brier = 0.0f64;
        let mut ll = 0.0f64;
        let mut ranked: Vec<(u8, f64)> = Vec::with_capacity(TOTAL_NUMBERS);
        for b in 1..=TOTAL_NUMBERS {
            let p = cal_probs[b - 1].clamp(1e-9, 1.0 - 1e-9);
            let y = if target_mask[b] { 1.0 } else { 0.0 };
            let e = p - y;
            brier += e * e;
            ll += -(y * p.ln() + (1.0 - y) * (1.0 - p).ln());
            ranked.push((b as u8, p));
        }
        brier /= TOTAL_NUMBERS as f64;
        ll /= TOTAL_NUMBERS as f64;

        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let h5 = ranked.iter().take(5).filter(|(b, _)| target_mask[*b as usize]).count();
        let h10 = ranked.iter().take(10).filter(|(b, _)| target_mask[*b as usize]).count();

        sum_hits5 += h5;
        sum_hits10 += h10;
        if h5 > 0 {
            at_least_one += 1;
        }
        sum_brier += brier;
        sum_logloss += ll;
        sum_tau += best_tau;

        steps.push(EpigenomeBatchStepSummary {
            step_index: idx + 1,
            draw_timestamp: target.timestamp,
            hits_top5: h5,
            hits_top10: h10,
            brier_score: (brier * 1_000_000.0).round() / 1_000_000.0,
            log_loss: (ll * 1_000_000.0).round() / 1_000_000.0,
            best_tau_epi: best_tau,
        });

        past_steps.push((raw_scores, target_mask));
    }

    let n_f = target_steps as f64;
    let mean_brier = sum_brier / n_f;
    let mean_ll = sum_logloss / n_f;
    let bss = (h0_brier - mean_brier) / h0_brier;

    Ok(EpigenomeBatchWalkForwardResult {
        draw_name: timeline.draw_name.clone(),
        evaluated_draws_count: target_steps,
        mean_hits_top5: ((sum_hits5 as f64 / n_f) * 10000.0).round() / 10000.0,
        mean_hits_top10: ((sum_hits10 as f64 / n_f) * 10000.0).round() / 10000.0,
        at_least_one_hit_rate: ((at_least_one as f64 / n_f) * 10000.0).round() / 10000.0,
        mean_brier_epi: (mean_brier * 1_000_000.0).round() / 1_000_000.0,
        mean_brier_h0: (h0_brier * 1_000_000.0).round() / 1_000_000.0,
        brier_skill_vs_h0: (bss * 10000.0).round() / 10000.0,
        mean_log_loss_epi: (mean_ll * 1_000_000.0).round() / 1_000_000.0,
        mean_log_loss_h0: (h0_logloss * 1_000_000.0).round() / 1_000_000.0,
        calibrated_mean_tau: ((sum_tau / n_f) * 1000.0).round() / 1000.0,
        steps,
        engine_mode: "RUST_WASM_BATCH".to_string(),
    })
}

#[cfg(test)]
mod batch_tests {
    use super::*;
    use crate::in_memory_store::CompactDraw;

    fn build_test_timeline(count: usize, perturb_last: bool) -> DrawTimeline {
        let mut tl = DrawTimeline::new("NATIONAL".to_string(), "hebdomadaire".to_string());
        let mut state: u64 = 0x5A17_BEEF;
        for i in 0..count {
            let mut w = [0u8; NUMBERS_PER_DRAW];
            if perturb_last && i == count - 1 {
                w = [1, 2, 3, 4, 5];
            } else {
                let mut pool: Vec<u8> = (1..=90).collect();
                for slot in 0..NUMBERS_PER_DRAW {
                    state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                    let idx = ((state >> 32) as usize) % pool.len();
                    w[slot] = pool.swap_remove(idx);
                }
                w.sort_unstable();
            }
            tl.append(CompactDraw::new(1_700_000_000 + (i as u64) * 86_400, w, [0; 5]).unwrap());
        }
        tl
    }

    #[test]
    fn platinum_batch_walk_forward_is_deterministic_and_causal() {
        let tl1 = build_test_timeline(22, false);
        let tl2 = build_test_timeline(22, true);
        let cfg = PlatinumBatchWalkForwardConfig {
            steps: 4,
            regime_pivot: 0.80,
            forensic_gain: 1.0,
            phase_frequency: 1.0,
            shannon_entropy_filter: false,
            temporal_depth: 20,
            prior_weights_25: vec![],
        };
        let r1 = evaluate_platinum_walk_forward_batch(&tl1, &cfg).unwrap();
        let r1_dup = evaluate_platinum_walk_forward_batch(&tl1, &cfg).unwrap();
        let r2 = evaluate_platinum_walk_forward_batch(&tl2, &cfg).unwrap();

        assert_eq!(r1.brier_score, r1_dup.brier_score);
        assert_eq!(r1.trials, 4);
        assert_eq!(r1.details[..3], r2.details[..3]);
    }

    #[test]
    fn platinum_batch_auto_calibrate_selects_and_orders_presets() {
        let tl = build_test_timeline(22, false);
        let cfg = PlatinumBatchAutoCalibrateConfig {
            folds: 3,
            temporal_depth: 20,
            prior_weights_25: vec![],
            candidates: vec![],
        };
        let rep = auto_calibrate_platinum_batch(&tl, &cfg).unwrap();
        assert_eq!(rep.folds_evaluated, 3);
        assert!(rep.candidates.len() >= 4);
        assert!(rep.best_candidate.objective_score >= rep.candidates.last().unwrap().objective_score);
    }

    #[test]
    fn epigenome_batch_walk_forward_produces_calibrated_steps() {
        let tl = build_test_timeline(20, false);
        let cfg = EpigenomeBatchConfig {
            max_steps: 5,
            prior_weights_25: vec![],
        };
        let rep = evaluate_epigenome_walk_forward_batch(&tl, &cfg).unwrap();
        assert_eq!(rep.evaluated_draws_count, 5);
        assert_eq!(rep.steps.len(), 5);
        assert!(rep.mean_brier_epi > 0.0 && rep.mean_brier_epi < 0.5);
    }
}

