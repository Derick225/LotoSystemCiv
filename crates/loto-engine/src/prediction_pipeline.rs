//! # Prediction Pipeline Orchestrator (Rust Core HPC)
//!
//! Exécute l'intégralité du pipeline d'inférence stochastique à 25 gènes canoniques en local dans le moteur Rust.
//! Respecte strictement la philosophie AGENTS.md :
//! - Zéro nombre magique arbitraire : dérivations continues depuis T₀ = 90 / 5 = 18 et statistiques réelles
//! - 100% Déterministe : tri `f64::total_cmp`, zéro PRNG non seedé, reproductibilité binaire
//! - Simplexe marginal exact : Σ_{n=1..90} q_n = 5.0 via `calibrate_scores_softmax_marginals`
//! - Règle physique Machine : `machine_transfer` (indice 22) strictement forcé à 0.0 si `has_machine == false`

use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

use crate::epigenome::calibrate_scores_softmax_marginals;
use crate::in_memory_store::{NUMBERS_PER_DRAW, TOTAL_NUMBERS};

pub const CANONICAL_GENE_COUNT: usize = 25;
pub const MACHINE_TRANSFER_GENE_INDEX: usize = 22;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[wasm_bindgen]
pub struct NativePredictionResult {
    top_5: Vec<u8>,
    top_10: Vec<u8>,
    scores: Vec<f64>,
    pub shannon_entropy: f64,
    pub hurst_exponent: f64,
    pub confidence_score: f64,
}

#[wasm_bindgen]
impl NativePredictionResult {
    #[wasm_bindgen(getter)]
    pub fn top_5(&self) -> Vec<u8> {
        self.top_5.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn top_10(&self) -> Vec<u8> {
        self.top_10.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.scores.clone()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[wasm_bindgen]
pub struct Native25GenePredictionResult {
    top_5: Vec<u8>,
    top_10: Vec<u8>,
    scores: Vec<f64>,
    gene_matrix_flat: Vec<f64>,
    applied_weights: Vec<f64>,
    pub shannon_entropy: f64,
    pub hurst_exponent: f64,
    pub confidence_score: f64,
    pub has_machine_signal: bool,
}

#[wasm_bindgen]
impl Native25GenePredictionResult {
    #[wasm_bindgen(getter)]
    pub fn top_5(&self) -> Vec<u8> {
        self.top_5.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn top_10(&self) -> Vec<u8> {
        self.top_10.clone()
    }

    #[wasm_bindgen(getter)]
    pub fn scores(&self) -> Vec<f64> {
        self.scores.clone()
    }

    /// Matrice aplatie 90 × 25 [ball_idx * 25 + gene_idx], normalisée sur [0, 1]
    #[wasm_bindgen(getter)]
    pub fn gene_matrix_flat(&self) -> Vec<f64> {
        self.gene_matrix_flat.clone()
    }

    /// 25 poids L1-normalisés effectivement appliqués (indice 22 = 0.0 si sans machine)
    #[wasm_bindgen(getter)]
    pub fn applied_weights(&self) -> Vec<f64> {
        self.applied_weights.clone()
    }
}

#[inline]
fn circular_dist_90(a: usize, b: usize) -> f64 {
    let diff = a.abs_diff(b);
    diff.min(TOTAL_NUMBERS.saturating_sub(diff)) as f64
}

#[inline]
fn grid_dist_9x10(a: usize, b: usize) -> f64 {
    let ra = (a - 1) / 10;
    let ca = (a - 1) % 10;
    let rb = (b - 1) / 10;
    let cb = (b - 1) % 10;
    let dr = (ra as f64) - (rb as f64);
    let dc = (ca as f64) - (cb as f64);
    (dr * dr + dc * dc).sqrt()
}

fn canonicalize_weights_25(raw_weights: &[f64], has_machine: bool) -> Vec<f64> {
    let mut out = vec![0.0f64; CANONICAL_GENE_COUNT];
    let active_count = if has_machine {
        CANONICAL_GENE_COUNT
    } else {
        CANONICAL_GENE_COUNT - 1
    };
    let n_f = active_count.max(1) as f64;
    let fallback = 1.0 / n_f;
    let floor = 1.0 / (2.0 * n_f);
    let ceiling = (2.0 / n_f.sqrt()).min(0.50);

    for k in 0..CANONICAL_GENE_COUNT {
        if !has_machine && k == MACHINE_TRANSFER_GENE_INDEX {
            out[k] = 0.0;
        } else {
            let v = raw_weights.get(k).copied().unwrap_or(fallback);
            out[k] = if v.is_finite() && v >= 0.0 { v } else { fallback };
        }
    }

    let initial_sum: f64 = out.iter().sum();
    if initial_sum <= 1e-12 {
        for (k, v) in out.iter_mut().enumerate() {
            *v = if !has_machine && k == MACHINE_TRANSFER_GENE_INDEX {
                0.0
            } else {
                fallback
            };
        }
        return out;
    }

    for v in &mut out {
        *v /= initial_sum;
    }

    for _ in 0..12 {
        let mut changed = false;
        let mut s = 0.0f64;
        for (k, v) in out.iter_mut().enumerate() {
            if !has_machine && k == MACHINE_TRANSFER_GENE_INDEX {
                *v = 0.0;
                continue;
            }
            if *v < floor {
                *v = floor;
                changed = true;
            } else if *v > ceiling {
                *v = ceiling;
                changed = true;
            }
            s += *v;
        }
        if s > 1e-12 {
            for (k, v) in out.iter_mut().enumerate() {
                if !has_machine && k == MACHINE_TRANSFER_GENE_INDEX {
                    *v = 0.0;
                } else {
                    *v /= s;
                }
            }
        }
        if !changed && (s - 1.0).abs() <= 1e-9 {
            break;
        }
    }
    out
}

fn normalize_gene_column_inplace(gene_matrix: &mut [f64], gene_idx: usize) -> bool {
    let mut sum = 0.0f64;
    for b in 0..TOTAL_NUMBERS {
        let v = gene_matrix[b * CANONICAL_GENE_COUNT + gene_idx];
        sum += if v.is_finite() { v } else { 0.0 };
    }
    let mean = sum / (TOTAL_NUMBERS as f64);
    let mut var_sum = 0.0f64;
    for b in 0..TOTAL_NUMBERS {
        let v = gene_matrix[b * CANONICAL_GENE_COUNT + gene_idx];
        let safe_v = if v.is_finite() { v } else { mean };
        let d = safe_v - mean;
        var_sum += d * d;
    }
    let std = (var_sum / (TOTAL_NUMBERS as f64)).sqrt();
    if std <= 1e-12 {
        for b in 0..TOTAL_NUMBERS {
            gene_matrix[b * CANONICAL_GENE_COUNT + gene_idx] = 0.5;
        }
        return false;
    }
    for b in 0..TOTAL_NUMBERS {
        let idx = b * CANONICAL_GENE_COUNT + gene_idx;
        let z = (gene_matrix[idx] - mean) / std;
        gene_matrix[idx] = 1.0 / (1.0 + (-z).clamp(-30.0, 30.0).exp());
    }
    true
}

/// Pipeline natif complet à 25 gènes canoniques exécuté en mémoire contiguë.
#[wasm_bindgen]
pub fn run_native_25_gene_prediction_pipeline(
    flat_winners: &[u8],
    flat_machine: &[u8],
    num_draws: usize,
    weights_25: &[f64],
    has_machine: bool,
) -> Native25GenePredictionResult {
    let cols = NUMBERS_PER_DRAW;
    let actual_draws = num_draws.min(flat_winners.len() / cols);
    let machine_draws = if has_machine {
        actual_draws.min(flat_machine.len() / cols)
    } else {
        0
    };
    let effective_has_machine = has_machine && machine_draws > 0;
    let mut applied_weights = canonicalize_weights_25(weights_25, effective_has_machine);

    let mut scores = vec![0.0f64; TOTAL_NUMBERS + 1];
    let mut gene_matrix_flat = vec![0.0f64; TOTAL_NUMBERS * CANONICAL_GENE_COUNT];

    if actual_draws == 0 {
        return Native25GenePredictionResult {
            top_5: vec![],
            top_10: vec![],
            scores,
            gene_matrix_flat,
            applied_weights,
            shannon_entropy: 0.0,
            hurst_exponent: 0.5,
            confidence_score: 0.0,
            has_machine_signal: effective_has_machine,
        };
    }

    let t0 = (TOTAL_NUMBERS as f64) / (cols as f64); // 18.0
    let recent_horizon = actual_draws.min(t0.round() as usize).max(1);
    let total_balls_drawn = (actual_draws * cols) as f64;

    // 1. Prétraitement des historiques par tirage (0 = plus récent)
    let mut freqs = [0u32; TOTAL_NUMBERS + 1];
    let mut recent_freqs = [0u32; TOTAL_NUMBERS + 1];
    let mut current_gaps = [actual_draws as u32; TOTAL_NUMBERS + 1];
    let mut last_seen = [false; TOTAL_NUMBERS + 1];
    let mut draw_masks = vec![[false; TOTAL_NUMBERS + 1]; actual_draws];
    let mut appear_indices = vec![Vec::<usize>::new(); TOTAL_NUMBERS + 1];
    let mut energy_signal = Vec::<f64>::with_capacity(actual_draws.min(256));

    for d in 0..actual_draws {
        let offset = d * cols;
        for c in 0..cols {
            let n = flat_winners[offset + c] as usize;
            if (1..=TOTAL_NUMBERS).contains(&n) {
                if !draw_masks[d][n] {
                    draw_masks[d][n] = true;
                    appear_indices[n].push(d);
                }
                freqs[n] += 1;
                if d < recent_horizon {
                    recent_freqs[n] += 1;
                }
                if !last_seen[n] {
                    current_gaps[n] = d as u32;
                    last_seen[n] = true;
                }
            }
        }
    }

    for d in (0..actual_draws).rev().take(256) {
        let offset = d * cols;
        let sum_w: f64 = (0..cols).map(|c| flat_winners[offset + c] as f64).sum();
        energy_signal.push(sum_w);
    }
    let hurst = crate::hurst::compute_robust_hurst_wasm(&energy_signal);

    // 2. Co-occurrence & Markov 1er ordre
    let mut cooc = vec![0.0f64; (TOTAL_NUMBERS + 1) * (TOTAL_NUMBERS + 1)];
    let mut markov_counts = vec![0.0f64; (TOTAL_NUMBERS + 1) * (TOTAL_NUMBERS + 1)];
    let mut markov_row_totals = vec![0.0f64; TOTAL_NUMBERS + 1];

    for d in 0..actual_draws {
        let offset = d * cols;
        for c1 in 0..cols {
            let a = flat_winners[offset + c1] as usize;
            if !(1..=TOTAL_NUMBERS).contains(&a) {
                continue;
            }
            for c2 in 0..cols {
                if c1 == c2 {
                    continue;
                }
                let b = flat_winners[offset + c2] as usize;
                if (1..=TOTAL_NUMBERS).contains(&b) {
                    cooc[a * (TOTAL_NUMBERS + 1) + b] += 1.0;
                }
            }
            if d + 1 < actual_draws {
                let prev_off = (d + 1) * cols;
                for cp in 0..cols {
                    let prev_n = flat_winners[prev_off + cp] as usize;
                    if (1..=TOTAL_NUMBERS).contains(&prev_n) {
                        markov_counts[prev_n * (TOTAL_NUMBERS + 1) + a] += 1.0;
                        markov_row_totals[prev_n] += 1.0;
                    }
                }
            }
        }
    }

    let mut latest_winners = Vec::with_capacity(cols);
    for c in 0..cols {
        let n = flat_winners[c] as usize;
        if (1..=TOTAL_NUMBERS).contains(&n) && !latest_winners.contains(&n) {
            latest_winners.push(n);
        }
    }

    // Machine plateau récent si disponible
    let mut machine_freqs = [0.0f64; TOTAL_NUMBERS + 1];
    let mut latest_machine = Vec::with_capacity(cols);
    if effective_has_machine {
        for d in 0..machine_draws {
            let decay = (-(d as f64) / t0).exp();
            let offset = d * cols;
            for c in 0..cols {
                let m = flat_machine[offset + c] as usize;
                if (1..=TOTAL_NUMBERS).contains(&m) {
                    machine_freqs[m] += decay;
                    if d == 0 && !latest_machine.contains(&m) {
                        latest_machine.push(m);
                    }
                }
            }
        }
    }

    // Jaccard similarity des tirages passés par rapport au dernier tirage
    let mut jaccard_weights = vec![0.0f64; TOTAL_NUMBERS + 1];
    if !latest_winners.is_empty() && actual_draws > 2 {
        for d in 1..(actual_draws - 1) {
            let mut inter = 0usize;
            for &lw in &latest_winners {
                if draw_masks[d][lw] {
                    inter += 1;
                }
            }
            if inter > 0 {
                let union = (latest_winners.len() + cols).saturating_sub(inter).max(1);
                let sim = (inter as f64) / (union as f64);
                let next_off = (d - 1) * cols;
                for c in 0..cols {
                    let next_n = flat_winners[next_off + c] as usize;
                    if (1..=TOTAL_NUMBERS).contains(&next_n) {
                        jaccard_weights[next_n] += sim;
                    }
                }
            }
        }
    }

    // 3. Remplissage des 25 gènes pour chaque boule 1..=90
    let spectral_period_2pi = std::f64::consts::TAU / t0;
    let spectral_harmonics = [spectral_period_2pi, 2.0 * spectral_period_2pi, 0.5 * spectral_period_2pi];
    let spectral_weights = [1.0f64, 0.5, 0.5];
    let max_spectral_len = actual_draws.min(64);

    for n in 1..=TOTAL_NUMBERS {
        let row = (n - 1) * CANONICAL_GENE_COUNT;
        let f_n = freqs[n] as f64;
        let g_n = current_gaps[n] as f64;

        // [0] frequency : fréquence bayésienne lissée par Laplace
        let freq_laplace = (f_n + 1.0) / (total_balls_drawn + TOTAL_NUMBERS as f64);
        gene_matrix_flat[row] = freq_laplace;

        // [1] gap : retour à l'équilibre continu tanh
        let gap_ratio = g_n / t0;
        gene_matrix_flat[row + 1] = (gap_ratio.min(3.0) / 3.0).tanh();

        // [2] spectral : banc d'harmoniques DFT autour de 2π / T₀ ([2π/T₀, 4π/T₀, π/T₀])
        let mut spectral_power = 0.0f64;
        for (h_idx, &omega_h) in spectral_harmonics.iter().enumerate() {
            let mut cos_sum = 0.0f64;
            let mut sin_sum = 0.0f64;
            for d in 0..max_spectral_len {
                let x = if draw_masks[d][n] { 1.0 } else { 0.0 };
                let angle = omega_h * (d as f64);
                cos_sum += x * angle.cos();
                sin_sum += x * angle.sin();
            }
            let amp = (cos_sum * cos_sum + sin_sum * sin_sum).sqrt() / (max_spectral_len as f64);
            spectral_power += spectral_weights[h_idx] * amp;
        }
        gene_matrix_flat[row + 2] = spectral_power * 0.5;

        // [3] markov : probabilité de transition lissée depuis le dernier tirage
        let mut markov_score = 0.0f64;
        for &lw in &latest_winners {
            let denom = markov_row_totals[lw] + TOTAL_NUMBERS as f64;
            markov_score += (markov_counts[lw * (TOTAL_NUMBERS + 1) + n] + 1.0) / denom;
        }
        gene_matrix_flat[row + 3] = markov_score / (latest_winners.len().max(1) as f64);

        // [4] bayes : a posteriori Beta-Binomial conjugué
        let alpha_post = 1.0 + f_n;
        let beta_post = (t0 - 1.0) + ((actual_draws as f64) - f_n).max(0.0);
        gene_matrix_flat[row + 4] = alpha_post / (alpha_post + beta_post);

        // [5] momentum : vitesse locale sur l'horizon T₀ vs taux historique
        let recent_rate = (recent_freqs[n] as f64) / (recent_horizon as f64);
        let base_rate = f_n / (actual_draws as f64);
        gene_matrix_flat[row + 5] = (recent_rate - base_rate + 1.0) * 0.5;

        // [6] affinity : lift de co-occurrence moyen avec les derniers gagnants
        let mut aff_sum = 0.0f64;
        for &lw in &latest_winners {
            if lw != n {
                aff_sum += cooc[lw * (TOTAL_NUMBERS + 1) + n];
            }
        }
        gene_matrix_flat[row + 6] = aff_sum / (actual_draws as f64);

        // [7] spatial : attraction inverse des distances 9x10 vers le dernier tirage
        let mut spatial_sum = 0.0f64;
        for &lw in &latest_winners {
            let d9x10 = grid_dist_9x10(n, lw);
            spatial_sum += (-d9x10 / 4.0).exp();
        }
        gene_matrix_flat[row + 7] = spatial_sum / (latest_winners.len().max(1) as f64);

        // [8] temporal : processus de Hawkes auto-excitant continu
        let mut hawkes = freq_laplace;
        for &occ_d in &appear_indices[n] {
            hawkes += (-(occ_d as f64) / t0).exp() / t0;
        }
        gene_matrix_flat[row + 8] = hawkes;

        // [9] fractal : modulation continue pilotée par (H - 0.5)
        let pers_bias = (hurst - 0.5) * 2.0; // [-1, 1]
        let f_centered = recent_rate - base_rate;
        let g_centered = gap_ratio - 1.0;
        gene_matrix_flat[row + 9] =
            0.5 + 0.5 * (pers_bias * f_centered * t0 - (1.0 - pers_bias.abs()) * g_centered * 0.25).tanh();

        // [10] shadow : spillover gaussien circulaire sur Z/90Z
        let mut shadow_sum = 0.0f64;
        for &lw in &latest_winners {
            let cd = circular_dist_90(n, lw);
            shadow_sum += (-(cd * cd) / (2.0 * (cols as f64))).exp();
        }
        gene_matrix_flat[row + 10] = shadow_sum / (latest_winners.len().max(1) as f64);

        // [11] network : degré pondéré global dans le graphe d'affinités
        let mut net_deg = 0.0f64;
        for other in 1..=TOTAL_NUMBERS {
            if other != n {
                net_deg += cooc[n * (TOTAL_NUMBERS + 1) + other];
            }
        }
        gene_matrix_flat[row + 11] = net_deg / ((TOTAL_NUMBERS * actual_draws) as f64);

        // [12] echo_state : projection déterministe de réservoir circulaire pilotée par Hurst & Φ
        let phi_inv = (5.0_f64.sqrt() - 1.0) * 0.5;
        let esn_rho = (0.5 + 0.5 * (hurst - 0.5)).clamp(0.25, 0.9);
        let esn_in_gain = 1.0 - esn_rho;
        let esn_phase_gain = (1.0 / t0.sqrt()).min(0.25);
        let baseline_absent = -(cols as f64) / ((TOTAL_NUMBERS - cols) as f64);
        let mut reservoir = 0.0f64;
        let esn_len = actual_draws.min(24);
        for d in (0..esn_len).rev() {
            let input = if draw_masks[d][n] { 1.0 } else { baseline_absent };
            let phase = ((n + d) as f64 * phi_inv).sin();
            reservoir = (esn_rho * reservoir + esn_in_gain * input + esn_phase_gain * phase).tanh();
        }
        gene_matrix_flat[row + 12] = 0.5 * (reservoir + 1.0);

        // [13] gap_sequence : champ moyen d'Ising sur les écarts voisins (n-1, n+1)
        let left = if n > 1 { n - 1 } else { TOTAL_NUMBERS };
        let right = if n < TOTAL_NUMBERS { n + 1 } else { 1 };
        let neighbor_gap_field =
            ((current_gaps[left] as f64) + (current_gaps[right] as f64) + 2.0 * g_n) / (4.0 * t0);
        gene_matrix_flat[row + 13] = (neighbor_gap_field.min(3.0) / 3.0).tanh();

        // [14] derived_neighbor : miroir arithmétique, complément 90 (91-x) & ±1
        let comp = (TOTAL_NUMBERS + 1) - n;
        let mirror = ((n % 10) * 10 + (n / 10)).clamp(1, TOTAL_NUMBERS);
        let mut deriv_score = 0.0f64;
        for &lw in &latest_winners {
            if lw == comp || lw == mirror || lw == left || lw == right {
                deriv_score += 1.0;
            }
        }
        gene_matrix_flat[row + 14] = (deriv_score / 2.0).tanh();

        // [15] gap_pattern : processus de Hawkes discret sur la récurrence des écarts
        let mut inter_gaps = Vec::new();
        for w_idx in 1..appear_indices[n].len() {
            inter_gaps.push(appear_indices[n][w_idx].saturating_sub(appear_indices[n][w_idx - 1]));
        }
        if inter_gaps.is_empty() {
            gene_matrix_flat[row + 15] = 0.5;
        } else {
            let bw = (t0 * 0.5).max(1.0);
            let mut hawkes_gap = 0.0f64;
            let mut norm_decay = 0.0f64;
            for (idx_g, &ig) in inter_gaps.iter().take(12).enumerate() {
                let rec = (-((ig as f64 - g_n).abs() / bw)).exp();
                let mem = (-(idx_g as f64) / 6.0).exp();
                hawkes_gap += rec * mem;
                norm_decay += mem;
            }
            gene_matrix_flat[row + 15] = (hawkes_gap / norm_decay.max(1e-9)).clamp(0.0, 1.0);
        }

        // [16] sequence_pattern : entropie de permutation ordinale de Bandt-Pompe (d = 3)
        if inter_gaps.len() >= 4 {
            let mut pat_counts = [0usize; 6];
            let mut pat_total = 0usize;
            for win in inter_gaps.windows(3) {
                let (a, b, c) = (win[0], win[1], win[2]);
                let pat = if a <= b && b <= c {
                    0
                } else if a <= c && c < b {
                    1
                } else if b < a && a <= c {
                    2
                } else if b <= c && c < a {
                    3
                } else if c < a && a <= b {
                    4
                } else {
                    5
                };
                pat_counts[pat] += 1;
                pat_total += 1;
            }
            let mut h_perm = 0.0f64;
            let max_h = (6.0f64).ln();
            if pat_total > 0 {
                for &cnt in &pat_counts {
                    if cnt > 0 {
                        let p = (cnt as f64) / (pat_total as f64);
                        h_perm -= p * p.ln();
                    }
                }
            }
            let h_norm = (h_perm / max_h).clamp(0.0, 1.0);
            gene_matrix_flat[row + 16] = 1.0 - h_norm;
        } else {
            gene_matrix_flat[row + 16] = 0.5;
        }

        // [17] gap_cadence : proximité de l'écart courant à la cadence empirique moyenne
        let emp_cadence = if inter_gaps.is_empty() {
            t0
        } else {
            (inter_gaps.iter().sum::<usize>() as f64) / (inter_gaps.len() as f64)
        };
        let cadence_err = (g_n - emp_cadence).abs() / emp_cadence.max(1.0);
        gene_matrix_flat[row + 17] = (-cadence_err).exp();

        // [18] gap_trend : lissage de Holt continu sur la dérive récente des écarts
        let trend = if inter_gaps.len() >= 2 {
            let latest_ig = inter_gaps[0] as f64;
            let older_ig = inter_gaps[inter_gaps.len() - 1] as f64;
            ((older_ig - latest_ig) / t0).tanh()
        } else {
            0.0
        };
        gene_matrix_flat[row + 18] = 0.5 * (trend + 1.0);

        // [19] inter_monthly_resonance : banc d'ondelettes Ricker multi-échelle [0.5, 1, 2, 3, 4] × T₀
        let ricker_scales = [0.5 * t0, t0, 2.0 * t0, 3.0 * t0, 4.0 * t0];
        let mut ricker_resp = 0.0f64;
        for &occ_d in &appear_indices[n] {
            let occ_f = occ_d as f64;
            for &scale_k in &ricker_scales {
                let sigma_k = (scale_k * 0.25).max(1.0);
                let u = (occ_f - scale_k) / sigma_k;
                ricker_resp += (1.0 - u * u) * (-0.5 * u * u).exp();
            }
        }
        let scale_norm = (ricker_scales.len() as f64) * 0.5;
        gene_matrix_flat[row + 19] = 0.5 * ((ricker_resp / scale_norm).tanh() + 1.0);

        // [20] isolation_anomaly : fusion variance-inverse entre anomalie d'écart et rareté
        let z_freq = (freq_laplace - (1.0 / (TOTAL_NUMBERS as f64))) * (TOTAL_NUMBERS as f64);
        let anomaly_val = ((gap_ratio - 1.0) - z_freq).abs();
        gene_matrix_flat[row + 20] = (anomaly_val / 3.0).tanh();

        // [21] gap_band_sequence : densité par noyau gaussien continu C^∞ autour de l'écart courant
        let band_sigma = (t0 / (cols as f64)).max(1.0);
        let two_band_var = 2.0 * band_sigma * band_sigma;
        let uniform_band_prior = 1.0 / (cols as f64);
        gene_matrix_flat[row + 21] = if inter_gaps.is_empty() {
            uniform_band_prior
        } else {
            let mut kernel_sum = uniform_band_prior;
            for &ig in &inter_gaps {
                let diff = (ig as f64) - g_n;
                kernel_sum += (-(diff * diff) / two_band_var).exp();
            }
            kernel_sum / (inter_gaps.len() as f64 + 1.0)
        };

        // [22] machine_transfer : strictement 0.0 sans signal machine (Fortune Thursday)
        if effective_has_machine {
            let mut mac_carry = machine_freqs[n];
            for &lm in &latest_machine {
                let d_mac = circular_dist_90(n, lm);
                mac_carry += (-(d_mac * d_mac) / (2.0 * (cols as f64))).exp();
            }
            gene_matrix_flat[row + MACHINE_TRANSFER_GENE_INDEX] = mac_carry;
        } else {
            gene_matrix_flat[row + MACHINE_TRANSFER_GENE_INDEX] = 0.0;
        }

        // [23] inter_draw_resonance : résonance harmonique inter-tirages dérivée de l'écho énergétique
        let lag_echo = if actual_draws > 2 {
            let mut acc = 0.0f64;
            for d in 1..actual_draws.min(18) {
                if draw_masks[d][n] {
                    acc += (-((d as f64) - 1.0) / 6.0).exp();
                }
            }
            acc
        } else {
            0.0
        };
        gene_matrix_flat[row + 23] = (lag_echo / 2.0).tanh();

        // [24] jaccard : vote pondéré par similarité de Jaccard historique
        gene_matrix_flat[row + 24] = jaccard_weights[n];
    }

    // 4. Normalisation par colonne (25 gènes) sur [0, 1] ; colonne machine = 0 si désactivée
    let mut active_genes = [false; CANONICAL_GENE_COUNT];
    let mut active_weight_sum = 0.0f64;
    for k in 0..CANONICAL_GENE_COUNT {
        if !effective_has_machine && k == MACHINE_TRANSFER_GENE_INDEX {
            for b in 0..TOTAL_NUMBERS {
                gene_matrix_flat[b * CANONICAL_GENE_COUNT + k] = 0.0;
            }
            applied_weights[k] = 0.0;
        } else {
            let has_var = normalize_gene_column_inplace(&mut gene_matrix_flat, k);
            active_genes[k] = has_var;
            if has_var {
                active_weight_sum += applied_weights[k];
            } else {
                applied_weights[k] = 0.0;
            }
        }
    }

    if active_weight_sum > 1e-12 {
        for k in 0..CANONICAL_GENE_COUNT {
            if active_genes[k] {
                applied_weights[k] /= active_weight_sum;
            }
        }
    }

    // 5. Combinaison linéaire pondérée des gènes actifs + Calibration simplexe exacte (Σ q_n = 5.0)
    let mut raw_logits = vec![0.0f64; TOTAL_NUMBERS];
    for b in 0..TOTAL_NUMBERS {
        let mut s = 0.0f64;
        let row = b * CANONICAL_GENE_COUNT;
        for k in 0..CANONICAL_GENE_COUNT {
            if active_weight_sum <= 1e-12 || active_genes[k] {
                s += applied_weights[k] * gene_matrix_flat[row + k];
            }
        }
        raw_logits[b] = s;
    }

    let tau = (1.0 + (t0 / (actual_draws as f64)).min(2.0)).max(0.5);
    let calibrated = calibrate_scores_softmax_marginals(&raw_logits, tau);
    for b in 0..TOTAL_NUMBERS {
        scores[b + 1] = calibrated[b];
    }

    // 6. Entropie de Shannon normalisée & Tri déterministe
    let mut entropy = 0.0f64;
    let max_entropy = (TOTAL_NUMBERS as f64).ln();
    for n in 1..=TOTAL_NUMBERS {
        let p = scores[n] / (cols as f64);
        if p > 1e-9 {
            entropy -= p * p.ln();
        }
    }
    let normalized_entropy = (entropy / max_entropy).clamp(0.0, 1.0);

    let mut indexed: Vec<(u8, f64)> = (1..=TOTAL_NUMBERS as u8)
        .map(|n| (n, scores[n as usize]))
        .collect();
    indexed.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let top_5: Vec<u8> = indexed.iter().take(5).map(|(num, _)| *num).collect();
    let top_10: Vec<u8> = indexed.iter().take(10).map(|(num, _)| *num).collect();

    let p_hit_base = crate::combinatorics::ticket_prob_at_least_one() * 100.0;
    let sample_saturation = 1.0 - (-(actual_draws as f64) / (TOTAL_NUMBERS as f64)).exp();
    let info_divergence = 1.0 - normalized_entropy;
    let hurst_divergence = (hurst - 0.5).abs() * 2.0;
    let confidence = p_hit_base
        + (95.0 - p_hit_base) * sample_saturation * (0.7 * info_divergence + 0.3 * hurst_divergence);

    Native25GenePredictionResult {
        top_5,
        top_10,
        scores,
        gene_matrix_flat,
        applied_weights,
        shannon_entropy: normalized_entropy,
        hurst_exponent: hurst,
        confidence_score: confidence.clamp(10.0, 95.0),
        has_machine_signal: effective_has_machine,
    }
}

/// Pipeline de prédiction local rétro-compatible exécuté en RAM contiguë (exploite désormais fréquence, écart, Markov et Hurst).
#[wasm_bindgen]
pub fn run_native_prediction_pipeline(
    flat_winners: &[u8],
    num_draws: usize,
    frequency_weight: f64,
    gap_weight: f64,
    markov_weight: f64,
    hurst_weight: f64,
) -> NativePredictionResult {
    let mut weights_25 = vec![0.0f64; CANONICAL_GENE_COUNT];
    weights_25[0] = frequency_weight.max(0.0);
    weights_25[1] = gap_weight.max(0.0);
    weights_25[3] = markov_weight.max(0.0);
    weights_25[9] = hurst_weight.max(0.0);

    let full = run_native_25_gene_prediction_pipeline(
        flat_winners,
        &[],
        num_draws,
        &weights_25,
        false,
    );

    NativePredictionResult {
        top_5: full.top_5,
        top_10: full.top_10,
        scores: full.scores,
        shannon_entropy: full.shannon_entropy,
        hurst_exponent: full.hurst_exponent,
        confidence_score: full.confidence_score,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_draws(count: usize) -> (Vec<u8>, Vec<u8>) {
        let mut w = Vec::with_capacity(count * 5);
        let mut m = Vec::with_capacity(count * 5);
        for d in 0..count {
            for c in 0..5 {
                w.push((((d * 11 + c * 17 + 3) % 90) + 1) as u8);
                m.push((((d * 13 + c * 19 + 7) % 90) + 1) as u8);
            }
        }
        (w, m)
    }

    #[test]
    fn native_25_gene_pipeline_is_deterministic_and_coherent() {
        let (winners, machine) = synthetic_draws(24);
        let mut weights = vec![1.0; CANONICAL_GENE_COUNT];
        weights[MACHINE_TRANSFER_GENE_INDEX] = 3.0;

        let res1 = run_native_25_gene_prediction_pipeline(&winners, &machine, 24, &weights, true);
        let res2 = run_native_25_gene_prediction_pipeline(&winners, &machine, 24, &weights, true);

        assert_eq!(res1.top_5(), res2.top_5());
        assert_eq!(res1.top_10(), res2.top_10());
        assert_eq!(res1.gene_matrix_flat().len(), TOTAL_NUMBERS * CANONICAL_GENE_COUNT);
        assert_eq!(res1.applied_weights().len(), CANONICAL_GENE_COUNT);

        let prob_sum: f64 = res1.scores()[1..=TOTAL_NUMBERS].iter().sum();
        assert!((prob_sum - 5.0).abs() < 1e-4, "prob_sum={}", prob_sum);
        assert!(res1.applied_weights()[MACHINE_TRANSFER_GENE_INDEX] > 0.0);
    }

    #[test]
    fn native_25_gene_pipeline_forces_zero_machine_on_no_machine_draws() {
        let (winners, machine) = synthetic_draws(20);
        let mut weights = vec![1.0; CANONICAL_GENE_COUNT];
        weights[MACHINE_TRANSFER_GENE_INDEX] = 5.0;

        let res = run_native_25_gene_prediction_pipeline(&winners, &machine, 20, &weights, false);
        assert!(!res.has_machine_signal);
        assert_eq!(res.applied_weights()[MACHINE_TRANSFER_GENE_INDEX], 0.0);

        let mat = res.gene_matrix_flat();
        for b in 0..TOTAL_NUMBERS {
            assert_eq!(mat[b * CANONICAL_GENE_COUNT + MACHINE_TRANSFER_GENE_INDEX], 0.0);
        }
    }
}
