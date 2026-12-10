//! # Noyau Forensique 90 Boules & Walk-Forward Génique (Rust / WASM HPC)
//!
//! Implémentation vectorisée en mémoire contiguë (zéro GC, 100% déterministe, zéro hasard)
//! des deux calculs forensiques cœur de LotoPro Platinum Elite :
//! 1. `compute_gene_autopsy_90_wasm` : autopsie complète 90×K sur un tirage réel
//!    (contraste 5 boules gagnantes vs 85 non-gagnantes pour tous les gènes :
//!    ROC-AUC exact de Mann-Whitney, d de Cohen, rang descendant moyen, Top-18,
//!    dominance Z-score et score d'attribution continu).
//! 2. `compute_gene_walk_forward_wasm` : évaluation longitudinale et Walk-Forward
//!    hors échantillon sur N tirages historiques (N×90×K) : calibration marginale
//!    cohérente Σ q_n = 5, Brier Skill Score (BSS vs H0 = 5/90), Log-Loss, stabilité
//!    inter-tirages (écart-type AUC) et dérive récente (seconde moitié vs première moitié).

use std::cmp::Ordering;
use wasm_bindgen::prelude::*;

use crate::epigenome::{calibrate_scores_softmax_marginals, compute_rank_auc};

const DOMAIN_SIZE: usize = 90;
const TICKET_SIZE: usize = 5;
const EPS: f64 = 1e-12;
const PROB_EPS: f64 = 1e-9;

#[wasm_bindgen]
pub struct GeneAutopsy90WasmResult {
    pub evaluated_balls_count: u32,
    pub winners_count: u32,
    pub non_winners_count: u32,
    pub gene_count: u32,
    pub zero_variance_gene_count: u32,
    pub winner_mean_ensemble_rank: f64,
    pub ensemble_roc_auc: f64,
    pub top18_ensemble_hits: u32,
    ensemble_90: Vec<f64>,
    ensemble_ranks_90: Vec<f64>,
    gene_means_90: Vec<f64>,
    gene_stds_90: Vec<f64>,
    mean_winners: Vec<f64>,
    mean_non_winners: Vec<f64>,
    std_winners: Vec<f64>,
    std_non_winners: Vec<f64>,
    cohens_d: Vec<f64>,
    roc_auc: Vec<f64>,
    mean_winner_rank: Vec<f64>,
    top18_winner_hits: Vec<u32>,
    winner_dominance_count: Vec<u32>,
    attribution_score: Vec<f64>,
    verdict_codes: Vec<u8>,
    sorted_winners: Vec<u8>,
    winner_z_scores_flat: Vec<f64>,
}

#[wasm_bindgen]
impl GeneAutopsy90WasmResult {
    #[wasm_bindgen(getter)]
    pub fn ensemble_90(&self) -> Vec<f64> {
        self.ensemble_90.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn ensemble_ranks_90(&self) -> Vec<f64> {
        self.ensemble_ranks_90.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn gene_means_90(&self) -> Vec<f64> {
        self.gene_means_90.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn gene_stds_90(&self) -> Vec<f64> {
        self.gene_stds_90.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_winners(&self) -> Vec<f64> {
        self.mean_winners.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_non_winners(&self) -> Vec<f64> {
        self.mean_non_winners.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn std_winners(&self) -> Vec<f64> {
        self.std_winners.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn std_non_winners(&self) -> Vec<f64> {
        self.std_non_winners.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn cohens_d(&self) -> Vec<f64> {
        self.cohens_d.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn roc_auc(&self) -> Vec<f64> {
        self.roc_auc.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_winner_rank(&self) -> Vec<f64> {
        self.mean_winner_rank.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn top18_winner_hits(&self) -> Vec<u32> {
        self.top18_winner_hits.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn winner_dominance_count(&self) -> Vec<u32> {
        self.winner_dominance_count.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn attribution_score(&self) -> Vec<f64> {
        self.attribution_score.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn verdict_codes(&self) -> Vec<u8> {
        self.verdict_codes.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn sorted_winners(&self) -> Vec<u8> {
        self.sorted_winners.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn winner_z_scores_flat(&self) -> Vec<f64> {
        self.winner_z_scores_flat.clone()
    }
}

#[wasm_bindgen]
pub struct GeneWalkForwardWasmResult {
    pub num_draws: u32,
    pub num_genes: u32,
    pub verified_draws_count: u32,
    pub mean_ensemble_roc_auc: f64,
    pub mean_ensemble_brier: f64,
    pub uniform_brier_baseline: f64,
    pub ensemble_brier_skill_score: f64,
    pub mean_ensemble_log_loss: f64,
    pub uniform_log_loss_baseline: f64,
    pub mean_ensemble_winner_rank: f64,
    pub overall_top18_hit_rate: f64,
    mean_roc_auc: Vec<f64>,
    std_roc_auc: Vec<f64>,
    mean_cohens_d: Vec<f64>,
    mean_attribution_score: Vec<f64>,
    mean_winner_rank: Vec<f64>,
    top18_hit_rate: Vec<f64>,
    winner_dominance_rate: Vec<f64>,
    mean_active_weight: Vec<f64>,
    auc_trend_delta: Vec<f64>,
    brier_skill_lift: Vec<f64>,
    verdict_codes: Vec<u8>,
    signal_counts_flat: Vec<u32>,
    draw_ensemble_roc_auc: Vec<f64>,
    draw_ensemble_brier: Vec<f64>,
    draw_ensemble_log_loss: Vec<f64>,
    draw_ensemble_top18_hits: Vec<u32>,
}

#[wasm_bindgen]
impl GeneWalkForwardWasmResult {
    #[wasm_bindgen(getter)]
    pub fn mean_roc_auc(&self) -> Vec<f64> {
        self.mean_roc_auc.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn std_roc_auc(&self) -> Vec<f64> {
        self.std_roc_auc.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_cohens_d(&self) -> Vec<f64> {
        self.mean_cohens_d.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_attribution_score(&self) -> Vec<f64> {
        self.mean_attribution_score.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_winner_rank(&self) -> Vec<f64> {
        self.mean_winner_rank.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn top18_hit_rate(&self) -> Vec<f64> {
        self.top18_hit_rate.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn winner_dominance_rate(&self) -> Vec<f64> {
        self.winner_dominance_rate.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn mean_active_weight(&self) -> Vec<f64> {
        self.mean_active_weight.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn auc_trend_delta(&self) -> Vec<f64> {
        self.auc_trend_delta.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn brier_skill_lift(&self) -> Vec<f64> {
        self.brier_skill_lift.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn verdict_codes(&self) -> Vec<u8> {
        self.verdict_codes.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn signal_counts_flat(&self) -> Vec<u32> {
        self.signal_counts_flat.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn draw_ensemble_roc_auc(&self) -> Vec<f64> {
        self.draw_ensemble_roc_auc.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn draw_ensemble_brier(&self) -> Vec<f64> {
        self.draw_ensemble_brier.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn draw_ensemble_log_loss(&self) -> Vec<f64> {
        self.draw_ensemble_log_loss.clone()
    }
    #[wasm_bindgen(getter)]
    pub fn draw_ensemble_top18_hits(&self) -> Vec<u32> {
        self.draw_ensemble_top18_hits.clone()
    }
}

fn compute_descending_ranks(values: &[f64]) -> Vec<f64> {
    let n = values.len();
    if n == 0 {
        return Vec::new();
    }
    let mut indexed: Vec<(usize, f64)> = values
        .iter()
        .enumerate()
        .map(|(i, &v)| (i, if v.is_finite() { v } else { 0.0 }))
        .collect();
    indexed.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(Ordering::Equal)
            .then_with(|| a.0.cmp(&b.0))
    });

    let mut ranks = vec![0.0f64; n];
    let mut i = 0;
    while i < n {
        let mut j = i + 1;
        while j < n && (indexed[j].1 - indexed[i].1).abs() <= EPS {
            j += 1;
        }
        let avg_rank = 0.5 * ((i + 1 + j) as f64);
        for k in i..j {
            ranks[indexed[k].0] = avg_rank;
        }
        i = j;
    }
    ranks
}

fn mean_and_pop_std(vals: &[f64]) -> (f64, f64) {
    if vals.is_empty() {
        return (0.0, 0.0);
    }
    let n = vals.len() as f64;
    let mean = vals.iter().sum::<f64>() / n;
    let var = vals.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / n;
    (mean, var.max(0.0).sqrt())
}

#[inline]
fn classify_single_draw_verdict(roc_auc: f64, cohens_d: f64) -> u8 {
    if roc_auc >= 0.65 && cohens_d >= 0.45 {
        2 // STRONG_SIGNAL
    } else if roc_auc >= 0.55 && cohens_d > 0.1 {
        1 // POSITIVE
    } else if roc_auc <= 0.42 && cohens_d < -0.15 {
        3 // NEGATIVE
    } else {
        0 // NEUTRAL
    }
}

#[inline]
fn classify_longitudinal_verdict(mean_roc_auc: f64, mean_cohens_d: f64) -> u8 {
    if mean_roc_auc >= 0.62 && mean_cohens_d >= 0.35 {
        2 // STRONG_SIGNAL
    } else if mean_roc_auc >= 0.54 || mean_cohens_d >= 0.12 {
        1 // POSITIVE
    } else if mean_roc_auc <= 0.44 || mean_cohens_d <= -0.15 {
        3 // NEGATIVE
    } else {
        0 // NEUTRAL
    }
}

fn sanitize_winners(actual_winners: &[u8]) -> ([bool; DOMAIN_SIZE], Vec<u8>) {
    let mut mask = [false; DOMAIN_SIZE];
    let mut sorted = Vec::with_capacity(TICKET_SIZE);
    for &b in actual_winners {
        if (1..=DOMAIN_SIZE as u8).contains(&b) {
            let idx = (b - 1) as usize;
            if !mask[idx] {
                mask[idx] = true;
                sorted.push(b);
            }
        }
    }
    sorted.sort_unstable();
    (mask, sorted)
}

fn build_ensemble_90(
    matrix_flat: &[f64],
    ensemble_scores: &[f64],
    weights: &[f64],
    num_genes: usize,
) -> Vec<f64> {
    if ensemble_scores.len() == DOMAIN_SIZE {
        return ensemble_scores
            .iter()
            .map(|&v| if v.is_finite() { v } else { 0.0 })
            .collect();
    }

    let mut out = vec![0.0f64; DOMAIN_SIZE];
    if num_genes == 0 {
        return out;
    }

    let mut w_sum = 0.0f64;
    for g in 0..num_genes {
        let w = weights.get(g).copied().unwrap_or(0.0);
        if w.is_finite() && w > 0.0 {
            w_sum += w;
        }
    }

    for ball_idx in 0..DOMAIN_SIZE {
        let row_off = ball_idx * num_genes;
        if w_sum > EPS {
            let mut s_sum = 0.0f64;
            for g in 0..num_genes {
                let w = weights.get(g).copied().unwrap_or(0.0);
                if w.is_finite() && w > 0.0 {
                    let v = matrix_flat.get(row_off + g).copied().unwrap_or(0.0);
                    let clamped = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
                    s_sum += w * clamped;
                }
            }
            out[ball_idx] = s_sum / w_sum;
        } else {
            let mut s_sum = 0.0f64;
            for g in 0..num_genes {
                let v = matrix_flat.get(row_off + g).copied().unwrap_or(0.0);
                let clamped = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
                s_sum += clamped;
            }
            out[ball_idx] = s_sum / (num_genes as f64);
        }
    }
    out
}

struct SingleDrawCoreOutput {
    winners_count: usize,
    zero_variance_gene_count: u32,
    winner_mean_ensemble_rank: f64,
    ensemble_roc_auc: f64,
    top18_ensemble_hits: u32,
    ensemble_90: Vec<f64>,
    ensemble_ranks_90: Vec<f64>,
    gene_means_90: Vec<f64>,
    gene_stds_90: Vec<f64>,
    mean_winners: Vec<f64>,
    mean_non_winners: Vec<f64>,
    std_winners: Vec<f64>,
    std_non_winners: Vec<f64>,
    cohens_d: Vec<f64>,
    roc_auc: Vec<f64>,
    mean_winner_rank: Vec<f64>,
    top18_winner_hits: Vec<u32>,
    winner_dominance_count: Vec<u32>,
    attribution_score: Vec<f64>,
    verdict_codes: Vec<u8>,
    sorted_winners: Vec<u8>,
    winner_z_scores_flat: Vec<f64>,
}

fn compute_single_draw_core(
    matrix_flat: &[f64],
    ensemble_scores: &[f64],
    weights: &[f64],
    actual_winners: &[u8],
    num_genes: usize,
) -> SingleDrawCoreOutput {
    let (winner_mask, sorted_winners) = sanitize_winners(actual_winners);
    let winners_count = sorted_winners.len();

    if num_genes == 0 || winners_count == 0 || matrix_flat.len() < DOMAIN_SIZE * num_genes {
        return SingleDrawCoreOutput {
            winners_count,
            zero_variance_gene_count: 0,
            winner_mean_ensemble_rank: 45.5,
            ensemble_roc_auc: 0.5,
            top18_ensemble_hits: 0,
            ensemble_90: vec![0.0; DOMAIN_SIZE],
            ensemble_ranks_90: vec![45.5; DOMAIN_SIZE],
            gene_means_90: vec![0.0; num_genes],
            gene_stds_90: vec![0.0; num_genes],
            mean_winners: vec![0.0; num_genes],
            mean_non_winners: vec![0.0; num_genes],
            std_winners: vec![0.0; num_genes],
            std_non_winners: vec![0.0; num_genes],
            cohens_d: vec![0.0; num_genes],
            roc_auc: vec![0.5; num_genes],
            mean_winner_rank: vec![45.5; num_genes],
            top18_winner_hits: vec![0; num_genes],
            winner_dominance_count: vec![0; num_genes],
            attribution_score: vec![0.0; num_genes],
            verdict_codes: vec![0; num_genes],
            sorted_winners,
            winner_z_scores_flat: Vec::new(),
        };
    }

    let mut clean_matrix = vec![0.0f64; DOMAIN_SIZE * num_genes];
    for idx in 0..(DOMAIN_SIZE * num_genes) {
        let v = matrix_flat[idx];
        clean_matrix[idx] = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
    }

    let ensemble_90 = build_ensemble_90(&clean_matrix, ensemble_scores, weights, num_genes);
    let ensemble_ranks_90 = compute_descending_ranks(&ensemble_90);
    let ensemble_roc_auc = compute_rank_auc(&ensemble_90, &winner_mask);

    let mut winner_rank_sum = 0.0f64;
    let mut top18_ensemble_hits = 0u32;
    for idx in 0..DOMAIN_SIZE {
        if winner_mask[idx] {
            winner_rank_sum += ensemble_ranks_90[idx];
            if ensemble_ranks_90[idx] <= 18.0 {
                top18_ensemble_hits += 1;
            }
        }
    }
    let winner_mean_ensemble_rank = winner_rank_sum / (winners_count as f64);

    let mut gene_means_90 = vec![0.0f64; num_genes];
    let mut gene_stds_90 = vec![0.0f64; num_genes];
    let mut zero_variance_gene_count = 0u32;
    let mut col90 = vec![0.0f64; DOMAIN_SIZE];

    for g in 0..num_genes {
        for b in 0..DOMAIN_SIZE {
            col90[b] = clean_matrix[b * num_genes + g];
        }
        let (mean, std) = mean_and_pop_std(&col90);
        gene_means_90[g] = mean;
        gene_stds_90[g] = std;
        if std <= EPS {
            zero_variance_gene_count += 1;
        }
    }

    let mut winner_dominance_count = vec![0u32; num_genes];
    let mut winner_z_scores_flat = vec![0.0f64; winners_count * num_genes];

    for (w_pos, &ball) in sorted_winners.iter().enumerate() {
        let b_idx = (ball - 1) as usize;
        let mut best_g = 0usize;
        let mut best_z = f64::NEG_INFINITY;
        for g in 0..num_genes {
            let val = clean_matrix[b_idx * num_genes + g];
            let sd = gene_stds_90[g];
            let z = if sd > EPS { (val - gene_means_90[g]) / sd } else { 0.0 };
            winner_z_scores_flat[w_pos * num_genes + g] = z;
            if z > best_z {
                best_z = z;
                best_g = g;
            }
        }
        if best_z > 0.0 {
            winner_dominance_count[best_g] += 1;
        }
    }

    let mut mean_winners = vec![0.0f64; num_genes];
    let mut mean_non_winners = vec![0.0f64; num_genes];
    let mut std_winners = vec![0.0f64; num_genes];
    let mut std_non_winners = vec![0.0f64; num_genes];
    let mut cohens_d = vec![0.0f64; num_genes];
    let mut roc_auc = vec![0.5f64; num_genes];
    let mut mean_winner_rank = vec![45.5f64; num_genes];
    let mut top18_winner_hits = vec![0u32; num_genes];
    let mut attribution_score = vec![0.0f64; num_genes];
    let mut verdict_codes = vec![0u8; num_genes];

    let mut w_vals = Vec::with_capacity(winners_count);
    let mut nw_vals = Vec::with_capacity(DOMAIN_SIZE - winners_count);

    for g in 0..num_genes {
        for b in 0..DOMAIN_SIZE {
            col90[b] = clean_matrix[b * num_genes + g];
        }
        let ranks90 = compute_descending_ranks(&col90);
        w_vals.clear();
        nw_vals.clear();
        let mut w_rank_sum = 0.0f64;
        let mut top18_hits = 0u32;

        for b in 0..DOMAIN_SIZE {
            if winner_mask[b] {
                w_vals.push(col90[b]);
                w_rank_sum += ranks90[b];
                if ranks90[b] <= 18.0 {
                    top18_hits += 1;
                }
            } else {
                nw_vals.push(col90[b]);
            }
        }

        let (mw, sw) = mean_and_pop_std(&w_vals);
        let (mnw, snw) = mean_and_pop_std(&nw_vals);
        let df_w = w_vals.len().saturating_sub(1).max(1) as f64;
        let df_nw = nw_vals.len().saturating_sub(1).max(1) as f64;
        let denom_df = (w_vals.len() + nw_vals.len()).saturating_sub(2).max(1) as f64;
        let pooled_var = (df_w * sw * sw + df_nw * snw * snw) / denom_df;
        let pooled_std = pooled_var.max(0.0).sqrt();
        let d = if pooled_std > EPS {
            (mw - mnw) / pooled_std
        } else if (mw - mnw).abs() > EPS && gene_stds_90[g] > EPS {
            (mw - mnw) / gene_stds_90[g]
        } else {
            0.0
        };
        let auc = compute_rank_auc(&col90, &winner_mask);
        let m_rank = w_rank_sum / (w_vals.len().max(1) as f64);

        let auc_centered = (auc - 0.5) * 2.0;
        let d_compressed = (d * 0.5).tanh();
        let attr = (auc_centered + d_compressed) * 0.5;

        mean_winners[g] = mw;
        mean_non_winners[g] = mnw;
        std_winners[g] = sw;
        std_non_winners[g] = snw;
        cohens_d[g] = d;
        roc_auc[g] = auc;
        mean_winner_rank[g] = m_rank;
        top18_winner_hits[g] = top18_hits;
        attribution_score[g] = attr;
        verdict_codes[g] = classify_single_draw_verdict(auc, d);
    }

    SingleDrawCoreOutput {
        winners_count,
        zero_variance_gene_count,
        winner_mean_ensemble_rank,
        ensemble_roc_auc,
        top18_ensemble_hits,
        ensemble_90,
        ensemble_ranks_90,
        gene_means_90,
        gene_stds_90,
        mean_winners,
        mean_non_winners,
        std_winners,
        std_non_winners,
        cohens_d,
        roc_auc,
        mean_winner_rank,
        top18_winner_hits,
        winner_dominance_count,
        attribution_score,
        verdict_codes,
        sorted_winners,
        winner_z_scores_flat,
    }
}

/// Exécute l'autopsie complète 90×K sur un tirage unique en mémoire contiguë.
///
/// - `matrix_flat`: matrice [90 * num_genes] normalisée dans [0, 1] (row-major : boule 1..90)
/// - `ensemble_scores`: vecteur optionnel de longueur 90 (si vide, calculé par combinaison pondérée)
/// - `weights`: vecteur optionnel de poids par gène [num_genes]
/// - `actual_winners`: boules gagnantes réelles (1..90)
#[wasm_bindgen]
pub fn compute_gene_autopsy_90_wasm(
    matrix_flat: &[f64],
    ensemble_scores: &[f64],
    weights: &[f64],
    actual_winners: &[u8],
    num_genes: usize,
) -> GeneAutopsy90WasmResult {
    let core = compute_single_draw_core(
        matrix_flat,
        ensemble_scores,
        weights,
        actual_winners,
        num_genes,
    );
    let non_winners_count = DOMAIN_SIZE.saturating_sub(core.winners_count) as u32;
    GeneAutopsy90WasmResult {
        evaluated_balls_count: if matrix_flat.len() >= DOMAIN_SIZE * num_genes && num_genes > 0 {
            DOMAIN_SIZE as u32
        } else {
            0
        },
        winners_count: core.winners_count as u32,
        non_winners_count,
        gene_count: num_genes as u32,
        zero_variance_gene_count: core.zero_variance_gene_count,
        winner_mean_ensemble_rank: core.winner_mean_ensemble_rank,
        ensemble_roc_auc: core.ensemble_roc_auc,
        top18_ensemble_hits: core.top18_ensemble_hits,
        ensemble_90: core.ensemble_90,
        ensemble_ranks_90: core.ensemble_ranks_90,
        gene_means_90: core.gene_means_90,
        gene_stds_90: core.gene_stds_90,
        mean_winners: core.mean_winners,
        mean_non_winners: core.mean_non_winners,
        std_winners: core.std_winners,
        std_non_winners: core.std_non_winners,
        cohens_d: core.cohens_d,
        roc_auc: core.roc_auc,
        mean_winner_rank: core.mean_winner_rank,
        top18_winner_hits: core.top18_winner_hits,
        winner_dominance_count: core.winner_dominance_count,
        attribution_score: core.attribution_score,
        verdict_codes: core.verdict_codes,
        sorted_winners: core.sorted_winners,
        winner_z_scores_flat: core.winner_z_scores_flat,
    }
}

fn compute_brier_and_log_loss_90(scores90: &[f64], winner_mask: &[bool; DOMAIN_SIZE]) -> (f64, f64) {
    let probs = calibrate_scores_softmax_marginals(scores90, 1.0);
    let mut brier_sum = 0.0f64;
    let mut log_loss_sum = 0.0f64;
    for b in 0..DOMAIN_SIZE {
        let p = probs.get(b).copied().unwrap_or(TICKET_SIZE as f64 / DOMAIN_SIZE as f64)
            .clamp(PROB_EPS, 1.0 - PROB_EPS);
        let y = if winner_mask[b] { 1.0 } else { 0.0 };
        let diff = p - y;
        brier_sum += diff * diff;
        log_loss_sum -= y * p.ln() + (1.0 - y) * (1.0 - p).ln();
    }
    (brier_sum / (DOMAIN_SIZE as f64), log_loss_sum / (DOMAIN_SIZE as f64))
}

/// Évaluation longitudinale et Walk-Forward hors échantillon sur une séquence chronologique
/// de N tirages isolés d'un même tirage ou réseau fermé (`N × 90 × num_genes`).
#[wasm_bindgen]
pub fn compute_gene_walk_forward_wasm(
    matrices_flat: &[f64],
    winners_flat: &[u8],
    weights_flat: &[f64],
    verified_flags: &[u8],
    num_draws: usize,
    num_genes: usize,
) -> GeneWalkForwardWasmResult {
    let uniform_p = (TICKET_SIZE as f64) / (DOMAIN_SIZE as f64);
    let uniform_brier = uniform_p * (1.0 - uniform_p);
    let uniform_log_loss = -(uniform_p * uniform_p.ln() + (1.0 - uniform_p) * (1.0 - uniform_p).ln());

    let stride_m = DOMAIN_SIZE * num_genes;
    let effective_draws = if num_genes == 0 {
        0
    } else {
        num_draws
            .min(matrices_flat.len() / stride_m.max(1))
            .min(winners_flat.len() / TICKET_SIZE)
    };

    if effective_draws == 0 || num_genes == 0 {
        return GeneWalkForwardWasmResult {
            num_draws: 0,
            num_genes: num_genes as u32,
            verified_draws_count: 0,
            mean_ensemble_roc_auc: 0.5,
            mean_ensemble_brier: uniform_brier,
            uniform_brier_baseline: uniform_brier,
            ensemble_brier_skill_score: 0.0,
            mean_ensemble_log_loss: uniform_log_loss,
            uniform_log_loss_baseline: uniform_log_loss,
            mean_ensemble_winner_rank: 45.5,
            overall_top18_hit_rate: 0.0,
            mean_roc_auc: vec![0.5; num_genes],
            std_roc_auc: vec![0.0; num_genes],
            mean_cohens_d: vec![0.0; num_genes],
            mean_attribution_score: vec![0.0; num_genes],
            mean_winner_rank: vec![45.5; num_genes],
            top18_hit_rate: vec![0.0; num_genes],
            winner_dominance_rate: vec![0.0; num_genes],
            mean_active_weight: vec![0.0; num_genes],
            auc_trend_delta: vec![0.0; num_genes],
            brier_skill_lift: vec![0.0; num_genes],
            verdict_codes: vec![0; num_genes],
            signal_counts_flat: vec![0; num_genes * 4],
            draw_ensemble_roc_auc: Vec::new(),
            draw_ensemble_brier: Vec::new(),
            draw_ensemble_log_loss: Vec::new(),
            draw_ensemble_top18_hits: Vec::new(),
        };
    }

    let mut verified_draws_count = 0u32;
    let mut sum_ens_auc = 0.0f64;
    let mut sum_ens_brier = 0.0f64;
    let mut sum_ens_ll = 0.0f64;
    let mut sum_ens_rank = 0.0f64;
    let mut sum_ens_top18 = 0u32;
    let mut total_winner_slots = 0usize;

    let mut draw_ensemble_roc_auc = Vec::with_capacity(effective_draws);
    let mut draw_ensemble_brier = Vec::with_capacity(effective_draws);
    let mut draw_ensemble_log_loss = Vec::with_capacity(effective_draws);
    let mut draw_ensemble_top18_hits = Vec::with_capacity(effective_draws);

    // Stockage par gène pour moyenne, écart-type, dérive et Brier hors échantillon
    let mut auc_series = vec![Vec::with_capacity(effective_draws); num_genes];
    let mut sum_d = vec![0.0f64; num_genes];
    let mut sum_attr = vec![0.0f64; num_genes];
    let mut sum_rank = vec![0.0f64; num_genes];
    let mut sum_top18 = vec![0u32; num_genes];
    let mut sum_dom = vec![0u32; num_genes];
    let mut sum_weight = vec![0.0f64; num_genes];
    let mut sum_gene_brier = vec![0.0f64; num_genes];
    let mut signal_counts_flat = vec![0u32; num_genes * 4];

    let mut col90 = vec![0.0f64; DOMAIN_SIZE];
    let empty_ens: [f64; 0] = [];

    for t in 0..effective_draws {
        if verified_flags.get(t).copied().unwrap_or(0) != 0 {
            verified_draws_count += 1;
        }
        let m_start = t * stride_m;
        let m_slice = &matrices_flat[m_start..m_start + stride_m];
        let w_start = t * TICKET_SIZE;
        let winners_slice = &winners_flat[w_start..w_start + TICKET_SIZE];

        let draw_weights: &[f64] = if weights_flat.len() >= (t + 1) * num_genes {
            &weights_flat[t * num_genes..(t + 1) * num_genes]
        } else if weights_flat.len() >= num_genes {
            &weights_flat[..num_genes]
        } else {
            &[]
        };

        let core = compute_single_draw_core(
            m_slice,
            &empty_ens,
            draw_weights,
            winners_slice,
            num_genes,
        );
        let (winner_mask, _) = sanitize_winners(winners_slice);
        let (ens_brier, ens_ll) = compute_brier_and_log_loss_90(&core.ensemble_90, &winner_mask);

        sum_ens_auc += core.ensemble_roc_auc;
        sum_ens_brier += ens_brier;
        sum_ens_ll += ens_ll;
        sum_ens_rank += core.winner_mean_ensemble_rank;
        sum_ens_top18 += core.top18_ensemble_hits;
        total_winner_slots += core.winners_count.max(1);

        draw_ensemble_roc_auc.push(core.ensemble_roc_auc);
        draw_ensemble_brier.push(ens_brier);
        draw_ensemble_log_loss.push(ens_ll);
        draw_ensemble_top18_hits.push(core.top18_ensemble_hits);

        for g in 0..num_genes {
            auc_series[g].push(core.roc_auc[g]);
            sum_d[g] += core.cohens_d[g];
            sum_attr[g] += core.attribution_score[g];
            sum_rank[g] += core.mean_winner_rank[g];
            sum_top18[g] += core.top18_winner_hits[g];
            sum_dom[g] += core.winner_dominance_count[g];
            sum_weight[g] += draw_weights.get(g).copied().unwrap_or(0.0);

            match core.verdict_codes[g] {
                2 => signal_counts_flat[g * 4] += 1,     // strong
                1 => signal_counts_flat[g * 4 + 1] += 1, // positive
                3 => signal_counts_flat[g * 4 + 3] += 1, // negative
                _ => signal_counts_flat[g * 4 + 2] += 1, // neutral
            }

            for b in 0..DOMAIN_SIZE {
                let v = m_slice[b * num_genes + g];
                col90[b] = if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 };
            }
            let (g_brier, _) = compute_brier_and_log_loss_90(&col90, &winner_mask);
            sum_gene_brier[g] += g_brier;
        }
    }

    let n_f = effective_draws as f64;
    let slots_f = total_winner_slots.max(1) as f64;

    let mut mean_roc_auc = vec![0.5f64; num_genes];
    let mut std_roc_auc = vec![0.0f64; num_genes];
    let mut mean_cohens_d = vec![0.0f64; num_genes];
    let mut mean_attribution_score = vec![0.0f64; num_genes];
    let mut mean_winner_rank = vec![45.5f64; num_genes];
    let mut top18_hit_rate = vec![0.0f64; num_genes];
    let mut winner_dominance_rate = vec![0.0f64; num_genes];
    let mut mean_active_weight = vec![0.0f64; num_genes];
    let mut auc_trend_delta = vec![0.0f64; num_genes];
    let mut brier_skill_lift = vec![0.0f64; num_genes];
    let mut verdict_codes = vec![0u8; num_genes];

    for g in 0..num_genes {
        let (m_auc, s_auc) = mean_and_pop_std(&auc_series[g]);
        let m_d = sum_d[g] / n_f;
        mean_roc_auc[g] = m_auc;
        std_roc_auc[g] = s_auc;
        mean_cohens_d[g] = m_d;
        mean_attribution_score[g] = sum_attr[g] / n_f;
        mean_winner_rank[g] = sum_rank[g] / n_f;
        top18_hit_rate[g] = (sum_top18[g] as f64) / slots_f;
        winner_dominance_rate[g] = (sum_dom[g] as f64) / slots_f;
        mean_active_weight[g] = sum_weight[g] / n_f;
        brier_skill_lift[g] = 1.0 - (sum_gene_brier[g] / n_f) / uniform_brier;
        verdict_codes[g] = classify_longitudinal_verdict(m_auc, m_d);

        if effective_draws >= 2 {
            let mid = effective_draws / 2;
            let old_mean = auc_series[g][..mid].iter().sum::<f64>() / (mid as f64);
            let new_mean = auc_series[g][mid..].iter().sum::<f64>() / ((effective_draws - mid) as f64);
            auc_trend_delta[g] = new_mean - old_mean;
        }
    }

    let mean_ensemble_brier = sum_ens_brier / n_f;
    let ensemble_brier_skill_score = 1.0 - mean_ensemble_brier / uniform_brier;

    GeneWalkForwardWasmResult {
        num_draws: effective_draws as u32,
        num_genes: num_genes as u32,
        verified_draws_count,
        mean_ensemble_roc_auc: sum_ens_auc / n_f,
        mean_ensemble_brier,
        uniform_brier_baseline: uniform_brier,
        ensemble_brier_skill_score,
        mean_ensemble_log_loss: sum_ens_ll / n_f,
        uniform_log_loss_baseline: uniform_log_loss,
        mean_ensemble_winner_rank: sum_ens_rank / n_f,
        overall_top18_hit_rate: (sum_ens_top18 as f64) / slots_f,
        mean_roc_auc,
        std_roc_auc,
        mean_cohens_d,
        mean_attribution_score,
        mean_winner_rank,
        top18_hit_rate,
        winner_dominance_rate,
        mean_active_weight,
        auc_trend_delta,
        brier_skill_lift,
        verdict_codes,
        signal_counts_flat,
        draw_ensemble_roc_auc,
        draw_ensemble_brier,
        draw_ensemble_log_loss,
        draw_ensemble_top18_hits,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_draw_90_ball_detects_perfect_and_random_genes() {
        let num_genes = 2;
        let winners = [7u8, 19, 33, 54, 82];
        let mut matrix = vec![0.0f64; DOMAIN_SIZE * num_genes];
        for b in 1..=DOMAIN_SIZE {
            let is_win = winners.contains(&(b as u8));
            // Gene 0: perfect separation (0.95 for winners, 0.15 for non-winners)
            matrix[(b - 1) * num_genes] = if is_win { 0.95 } else { 0.15 };
            // Gene 1: inverted signal (0.05 for winners, 0.85 for non-winners)
            matrix[(b - 1) * num_genes + 1] = if is_win { 0.05 } else { 0.85 };
        }
        let weights = [0.8, 0.2];
        let res = compute_gene_autopsy_90_wasm(&matrix, &[], &weights, &winners, num_genes);

        assert_eq!(res.evaluated_balls_count, 90);
        assert_eq!(res.winners_count, 5);
        assert_eq!(res.non_winners_count, 85);
        assert!((res.roc_auc()[0] - 1.0).abs() < 1e-12);
        assert!((res.roc_auc()[1] - 0.0).abs() < 1e-12);
        assert!(res.cohens_d()[0] > 4.0);
        assert!(res.cohens_d()[1] < -4.0);
        assert_eq!(res.top18_winner_hits()[0], 5);
        assert_eq!(res.top18_winner_hits()[1], 0);
        assert_eq!(res.winner_dominance_count()[0], 5);
        assert_eq!(res.verdict_codes()[0], 2); // STRONG_SIGNAL
        assert_eq!(res.verdict_codes()[1], 3); // NEGATIVE
    }

    #[test]
    fn walk_forward_90_tracks_auc_drift_and_brier_skill() {
        let num_draws = 4;
        let num_genes = 2;
        let mut matrices = vec![0.0f64; num_draws * DOMAIN_SIZE * num_genes];
        let mut winners_flat = Vec::with_capacity(num_draws * TICKET_SIZE);
        let mut weights_flat = Vec::with_capacity(num_draws * num_genes);
        let verified = [1u8, 1, 1, 0];

        for t in 0..num_draws {
            let w = [
                ((t * 11) % 85 + 1) as u8,
                ((t * 11 + 13) % 85 + 1) as u8,
                ((t * 11 + 29) % 85 + 1) as u8,
                ((t * 11 + 47) % 85 + 1) as u8,
                ((t * 11 + 61) % 85 + 1) as u8,
            ];
            winners_flat.extend_from_slice(&w);
            weights_flat.extend_from_slice(&[0.7, 0.3]);

            for b in 1..=DOMAIN_SIZE {
                let is_win = w.contains(&(b as u8));
                let off = (t * DOMAIN_SIZE + (b - 1)) * num_genes;
                // Gene 0 improves in draws 2..3 (AUC=1.0) vs draws 0..1 (AUC=0.5)
                matrices[off] = if t < 2 {
                    0.50
                } else {
                    if is_win { 0.98 } else { 0.05 }
                };
                // Gene 1 stays flat
                matrices[off + 1] = 0.5;
            }
        }

        let wf = compute_gene_walk_forward_wasm(
            &matrices,
            &winners_flat,
            &weights_flat,
            &verified,
            num_draws,
            num_genes,
        );

        assert_eq!(wf.num_draws, 4);
        assert_eq!(wf.verified_draws_count, 3);
        assert!(wf.mean_roc_auc()[0] >= 0.75);
        assert!((wf.mean_roc_auc()[1] - 0.5).abs() < 1e-9);
        assert!(wf.auc_trend_delta()[0] > 0.0);
        assert!(wf.brier_skill_lift()[0] > 0.0);
        assert!(wf.brier_skill_lift()[1].abs() < 1e-9);
        assert!(wf.ensemble_brier_skill_score > 0.0);
    }
}
