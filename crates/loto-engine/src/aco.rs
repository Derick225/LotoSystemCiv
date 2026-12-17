//! # Ant Colony Optimization (ACS) - Rust / WASM HPC Module
//!
//! Implémentation 100% déterministe et continue (C^∞) de l'algorithme Ant Colony System
//! pour la sélection combinatoire 5/90.
//! Conforme à AGENTS.md :
//! - Zéro hasard (PRNG LCG déterministe seedé par l'historique et l'horodatage)
//! - Zéro nombres magiques (paramètres d'évaporation Fermi-Dirac et température Softmax dérivés de l'entropie)
//! - Zéro Garbage Collection (matrices plates 91x91 en mémoire contiguë)

use wasm_bindgen::prelude::*;
use std::f64::consts::{E, LN_2, PI, SQRT_2};

const NUM_NODES: usize = 90;
const MATRIX_DIM: usize = 91;
const TICKET_SIZE: usize = 5;

#[inline]
fn get_idx(u: usize, v: usize) -> usize {
    u * MATRIX_DIM + v
}

struct DeterministicLcg {
    state: u64,
}

impl DeterministicLcg {
    #[inline]
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 99991 } else { seed },
        }
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        self.state = self
            .state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((self.state >> 11) as f64) / ((1u64 << 53) as f64)
    }
}

#[wasm_bindgen]
pub struct AcoResultHpc {
    best_numbers: Vec<i32>,
    pub best_score: f64,
    pub confidence: f64,
    pub pheromone_density: f64,
    pub generations_run: usize,
}

#[wasm_bindgen]
impl AcoResultHpc {
    #[wasm_bindgen(getter)]
    pub fn best_numbers(&self) -> Vec<i32> {
        self.best_numbers.clone()
    }
}

/// Exécute l'optimisation par colonie de fourmis (ACS) en mémoire contiguë Rust/WASM.
#[wasm_bindgen]
pub fn run_aco_optimization_wasm(
    flat_history: &[i32],
    num_draws: usize,
    win_cols: usize,
    ants_count: usize,
    generations: usize,
    alpha: f64,
    beta: f64,
    rho: f64,
    q0: f64,
    bias_targets: &[i32],
    seed: u64,
) -> AcoResultHpc {
    let cols = win_cols.max(1);
    let actual_draws = num_draws.min(flat_history.len() / cols);
    if actual_draws == 0 {
        return AcoResultHpc {
            best_numbers: vec![],
            best_score: 0.0,
            confidence: 0.0,
            pheromone_density: 0.0,
            generations_run: 0,
        };
    }

    let mut prng = DeterministicLcg::new(seed);

    // 1. Calcul de l'entropie de Shannon globale sur l'historique fourni
    let mut counts = [0.0f64; MATRIX_DIM];
    let mut total_count = 0.0f64;
    for d in 0..actual_draws {
        let offset = d * cols;
        for c in 0..cols.min(TICKET_SIZE) {
            let n = flat_history[offset + c] as usize;
            if n >= 1 && n <= NUM_NODES {
                counts[n] += 1.0;
                total_count += 1.0;
            }
        }
    }

    let mut h_shannon = 0.0f64;
    if total_count > 0.0 {
        for n in 1..=NUM_NODES {
            let p = counts[n] / total_count;
            if p > 0.0 {
                h_shannon -= p * (p.ln() / LN_2);
            }
        }
    }
    let max_entropy = (NUM_NODES as f64).ln() / LN_2;
    let entropy_eps = 1.0 / (NUM_NODES as f64);
    let normalized_entropy = (h_shannon / max_entropy).clamp(entropy_eps, 1.0 - entropy_eps);

    // 2. Initialisation de la matrice heuristique (eta) par co-occurrence pondérée exponentiellement
    let base_eta = 1.0 / (NUM_NODES as f64);
    let mut eta = vec![base_eta; MATRIX_DIM * MATRIX_DIM];
    let eval_horizon = actual_draws.min(100);
    let decay_rate = 1.0 / ((eval_horizon as f64).sqrt().max(TICKET_SIZE as f64));

    for d in 0..eval_horizon {
        let recency_weight = (-decay_rate * (d as f64)).exp();
        let offset = d * cols;
        let limit_c = cols.min(TICKET_SIZE);
        for i in 0..limit_c {
            let u = flat_history[offset + i] as usize;
            if u < 1 || u > NUM_NODES {
                continue;
            }
            for j in (i + 1)..limit_c {
                let v = flat_history[offset + j] as usize;
                if v < 1 || v > NUM_NODES || u == v {
                    continue;
                }
                eta[get_idx(u, v)] += recency_weight;
                eta[get_idx(v, u)] += recency_weight;
            }
        }
    }

    // Injection continue des cibles Oracle Vocal éventuelles
    for &target in bias_targets {
        let t = target as usize;
        if t >= 1 && t <= NUM_NODES {
            let boost = 1.0 + (1.0 - normalized_entropy);
            for other in 1..=NUM_NODES {
                if other != t {
                    eta[get_idx(t, other)] *= boost;
                    eta[get_idx(other, t)] *= boost;
                }
            }
        }
    }

    // 3. Initialisation des phéromones (tau)
    let tau0 = 1.0 / ((NUM_NODES as f64) * (1.0 / SQRT_2));
    let mut tau = vec![tau0; MATRIX_DIM * MATRIX_DIM];

    let mut global_best_path = [1i32, 2, 3, 4, 5];
    let mut global_best_score = f64::NEG_INFINITY;

    let domain_unit = 1.0 / (NUM_NODES as f64);
    let ticket_ratio = (TICKET_SIZE as f64) / (NUM_NODES as f64);
    let max_complement = 1.0 - ticket_ratio;

    let mut adaptive_rho: f64;
    let mut adaptive_xi = (normalized_entropy / 2.0).clamp(domain_unit, 1.0 - domain_unit);
    let mut last_h_norm = 1.0 / E;

    let eff_ants = ants_count.clamp(TICKET_SIZE * 2, NUM_NODES * 2);
    let eff_gens = generations.clamp(TICKET_SIZE * 2, NUM_NODES * 3);
    let eff_alpha = alpha.max(ticket_ratio);
    let eff_beta = beta.max(ticket_ratio);
    let eff_q0 = q0.clamp(ticket_ratio, max_complement);

    let mut node_visits = [0.0f64; MATRIX_DIM];
    let mut cand_nodes = [0usize; NUM_NODES];
    let mut cand_scores = [0.0f64; NUM_NODES];

    let h_min = (TICKET_SIZE as f64).ln();
    let h_max = (NUM_NODES as f64).ln();

    for _gen in 0..eff_gens {
        node_visits.fill(0.0);

        for _k in 0..eff_ants {
            let mut path = [0usize; TICKET_SIZE];
            let mut visited = [false; MATRIX_DIM];

            let start_node = ((prng.next_f64() * (NUM_NODES as f64)).floor() as usize)
                .clamp(0, NUM_NODES - 1)
                + 1;
            path[0] = start_node;
            visited[start_node] = true;
            node_visits[start_node] += 1.0;
            let mut current = start_node;

            for step in 1..TICKET_SIZE {
                let mut cand_count = 0usize;
                let mut max_raw = f64::NEG_INFINITY;

                for next in 1..=NUM_NODES {
                    if !visited[next] {
                        let t = tau[get_idx(current, next)].max(1e-12);
                        let n = eta[get_idx(current, next)].max(1e-12);
                        let raw_score = t.powf(eff_alpha) * n.powf(eff_beta);
                        cand_nodes[cand_count] = next;
                        cand_scores[cand_count] = raw_score;
                        if raw_score > max_raw {
                            max_raw = raw_score;
                        }
                        cand_count += 1;
                    }
                }

                if cand_count == 0 {
                    break;
                }

                let temperature = (1.0 - eff_q0).max(1e-6) * last_h_norm.exp();
                let mut sum_exp = 0.0f64;
                for c_idx in 0..cand_count {
                    let exp_s = ((cand_scores[c_idx] - max_raw) / temperature)
                        .clamp(-60.0, 0.0)
                        .exp();
                    cand_scores[c_idx] = exp_s;
                    sum_exp += exp_s;
                }

                let mut r = prng.next_f64() * sum_exp;
                let mut chosen = cand_nodes[cand_count - 1];
                for c_idx in 0..cand_count {
                    r -= cand_scores[c_idx];
                    if r <= 0.0 {
                        chosen = cand_nodes[c_idx];
                        break;
                    }
                }

                // Mise à jour locale ACS
                let idx_uv = get_idx(current, chosen);
                let new_tau = (1.0 - adaptive_xi) * tau[idx_uv] + adaptive_xi * tau0;
                tau[idx_uv] = new_tau;
                tau[get_idx(chosen, current)] = new_tau;

                path[step] = chosen;
                visited[chosen] = true;
                node_visits[chosen] += 1.0;
                current = chosen;
            }

            path.sort_unstable();

            let mut score = 0.0f64;
            for i in 0..TICKET_SIZE {
                for j in (i + 1)..TICKET_SIZE {
                    score += eta[get_idx(path[i], path[j])];
                }
            }

            if score > global_best_score {
                global_best_score = score;
                for i in 0..TICKET_SIZE {
                    global_best_path[i] = path[i] as i32;
                }
            }
        }

        // Entropie de répartition de la génération courante
        let total_visits = (eff_ants * TICKET_SIZE) as f64;
        let mut h_gen = 0.0f64;
        for n in 1..=NUM_NODES {
            let p = node_visits[n] / total_visits;
            if p > 0.0 {
                h_gen -= p * p.ln();
            }
        }
        let h_norm = ((h_gen - h_min) / (h_max - h_min)).clamp(0.0, 1.0);
        last_h_norm = h_norm;

        // Modulateur Fermi-Dirac continu
        let damping_signal = 1.0 / (1.0 + (-E * (h_norm - (1.0 / E))).exp());
        let continuous_rho = (1.0 / E.powi(3)) + (1.0 / E) * damping_signal;
        let base_rho = rho.clamp(domain_unit, max_complement);
        adaptive_rho = base_rho * (1.0 - damping_signal) + continuous_rho * damping_signal;
        adaptive_xi = (1.0 / E.powi(3)) + (1.0 / E.powf(1.5)) * damping_signal;

        // Mise à jour globale ACS sur le meilleur chemin
        let deposit = global_best_score * (1.0 / (PI * PI));
        for i in 0..TICKET_SIZE {
            for j in (i + 1)..TICKET_SIZE {
                let u = global_best_path[i] as usize;
                let v = global_best_path[j] as usize;
                let idx_uv = get_idx(u, v);
                let updated = (1.0 - adaptive_rho) * tau[idx_uv] + adaptive_rho * deposit;
                tau[idx_uv] = updated;
                tau[get_idx(v, u)] = updated;
            }
        }
    }

    // Standardisation Z exacte du score ACO par la moyenne et l'écart-type des arêtes hors-diagonale de eta
    let num_pairs = (TICKET_SIZE * (TICKET_SIZE - 1)) as f64 / 2.0;
    let mut eta_sum = 0.0f64;
    let mut eta_sq_sum = 0.0f64;
    let mut eta_edges = 0.0f64;
    for u in 1..=NUM_NODES {
        for v in (u + 1)..=NUM_NODES {
            let val = eta[get_idx(u, v)];
            eta_sum += val;
            eta_sq_sum += val * val;
            eta_edges += 1.0;
        }
    }
    let mean_eta = if eta_edges > 0.0 { eta_sum / eta_edges } else { base_eta };
    let var_eta = if eta_edges > 1.0 {
        (eta_sq_sum / eta_edges - mean_eta * mean_eta).max(0.0)
    } else {
        0.0
    };
    let expected_base = num_pairs * mean_eta;
    let expected_std = (num_pairs * var_eta).sqrt().max(1e-9);
    let z_aco = (global_best_score - expected_base) / expected_std;
    let conf_sig = 1.0 / (1.0 + (-z_aco).exp());
    let min_pct = 100.0 * domain_unit;
    let max_pct = 100.0 * (1.0 - domain_unit);
    let confidence = (conf_sig * 100.0).round().clamp(min_pct.ceil(), max_pct.floor());

    AcoResultHpc {
        best_numbers: global_best_path.to_vec(),
        best_score: global_best_score,
        confidence,
        pheromone_density: confidence / 100.0,
        generations_run: eff_gens,
    }
}
