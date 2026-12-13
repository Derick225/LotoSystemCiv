/* tslint:disable */
/* eslint-disable */

export class AcoResultHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly best_numbers: Int32Array;
    best_score: number;
    confidence: number;
    generations_run: number;
    pheromone_density: number;
}

/**
 * Résultat de l'optimisation combinatoire par recuit simulé
 */
export class AnnealingOptimizationResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly best_combination: Int32Array;
    readonly best_energy: number;
    readonly iterations_run: number;
}

export enum BettingStrategyWasm {
    Flat = 0,
    Martingale = 1,
    Kelly = 2,
    ConfidenceSmart = 3,
}

export class ClosedLoopAutopsyResultHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly updated_weights: Float64Array;
    brier_score: number;
    divergence_metric: number;
    exact_hits: number;
    near_misses: number;
    rmse: number;
    wasserstein_distance: number;
}

/**
 * Structure de résultat pour l'analyse des cooccurrences inter-tirages
 */
export class CooccurrenceTensorResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly conditioned_pair_hits: Int32Array;
    readonly dyad_matrix: Int32Array;
    readonly target_pair_hits: Int32Array;
    readonly total_pairs_evaluated: number;
}

/**
 * Résultat vectorisé du Noyau de Hawkes Croisé (Cross-Exciting Hawkes Process)
 */
export class CrossHawkesWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly intensities: Float64Array;
    readonly lag_excitations: Float64Array;
    readonly net_excitations: Float64Array;
    readonly total_energy: number;
}

export class CyclicBatchReportHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get_ball(idx: number): number;
    get_hazard_rate(idx: number): number;
    get_phase_angle(idx: number): number;
    get_phase_resonance(idx: number): number;
    get_quality_factor(idx: number): number;
    get_score(idx: number): number;
    readonly count: number;
}

export class CyclicCandidateHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    ball: number;
    hazard_rate: number;
    phase_angle_deg: number;
    phase_resonance: number;
    quality_factor: number;
    score: number;
}

export class EpigenomeMatrixWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly epistatic_matrix_flat: Float64Array;
    readonly epistatic_synergy: Float64Array;
    readonly evidence_samples_flat: Float64Array;
    readonly gene_stability: Float64Array;
    readonly post_mortem_signal: Float64Array;
    readonly raw_target_weights: Float64Array;
    num_genes: number;
}

export class EpigenomeWalkForwardWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly base_inc_probs: Float64Array;
    readonly epi_inc_probs: Float64Array;
    readonly top5_base: Uint8Array;
    readonly top5_epi: Uint8Array;
    auc_base: number;
    auc_epi: number;
    brier_base: number;
    brier_epi: number;
    expected_hits_top5_base: number;
    expected_hits_top5_epi: number;
    hits_top10_base: number;
    hits_top10_epi: number;
    hits_top5_base: number;
    hits_top5_epi: number;
    log_loss_base: number;
    log_loss_epi: number;
}

export class GapRangeAnalysisWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly ball_active_channels: Uint8Array;
    readonly ball_channel_z_flat: Float64Array;
    readonly ball_current_gaps: Int32Array;
    readonly ball_stouffer_p: Float64Array;
    readonly ball_stouffer_z: Float64Array;
    readonly bin_z_scores: Float64Array;
    readonly blended_probs: Float64Array;
    readonly drought_draws: Int32Array;
    readonly drought_pressure: Float64Array;
    readonly drought_z_scores: Float64Array;
    readonly model_weights: Float64Array;
    readonly optimal_five: Uint8Array;
    readonly pool_baseline_probs: Float64Array;
    readonly reserve_two: Uint8Array;
    readonly top_predicted_bins: Uint8Array;
    readonly tranche_quotas: Uint8Array;
    readonly transition_matrix_order1: Float64Array;
    expected_next_mean: number;
    kl_m1: number;
    kl_m2: number;
    selection_confidence: number;
    ticket_stouffer_z: number;
    total_analyzed_draws: number;
    wasserstein_bandwidth: number;
}

export class GapRangeWalkForwardWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly step_actual_counts: Uint8Array;
    readonly step_brier_scores: Float64Array;
    readonly step_draw_indices: Int32Array;
    readonly step_optimal_five_hits: Uint8Array;
    readonly step_predicted_top3: Uint8Array;
    avg_balls_covered_per_draw: number;
    avg_selection_hits_per_draw: number;
    brier_skill_score: number;
    eval_count: number;
    h0_brier_score: number;
    mean_brier_score: number;
    min_train_draws: number;
    selection_at_least_one_hit_rate: number;
    top1_h0_chance_rate: number;
    top1_success_rate: number;
    top3_ball_coverage_rate: number;
    top3_h0_chance_rate: number;
}

export class GeneAutopsy90WasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly attribution_score: Float64Array;
    readonly cohens_d: Float64Array;
    readonly ensemble_90: Float64Array;
    readonly ensemble_ranks_90: Float64Array;
    readonly gene_means_90: Float64Array;
    readonly gene_stds_90: Float64Array;
    readonly mean_non_winners: Float64Array;
    readonly mean_winner_rank: Float64Array;
    readonly mean_winners: Float64Array;
    readonly roc_auc: Float64Array;
    readonly sorted_winners: Uint8Array;
    readonly std_non_winners: Float64Array;
    readonly std_winners: Float64Array;
    readonly top18_winner_hits: Uint32Array;
    readonly verdict_codes: Uint8Array;
    readonly winner_dominance_count: Uint32Array;
    readonly winner_z_scores_flat: Float64Array;
    ensemble_roc_auc: number;
    evaluated_balls_count: number;
    gene_count: number;
    non_winners_count: number;
    top18_ensemble_hits: number;
    winner_mean_ensemble_rank: number;
    winners_count: number;
    zero_variance_gene_count: number;
}

export class GeneWalkForwardWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly auc_trend_delta: Float64Array;
    readonly brier_skill_lift: Float64Array;
    readonly draw_ensemble_brier: Float64Array;
    readonly draw_ensemble_log_loss: Float64Array;
    readonly draw_ensemble_roc_auc: Float64Array;
    readonly draw_ensemble_top18_hits: Uint32Array;
    readonly mean_active_weight: Float64Array;
    readonly mean_attribution_score: Float64Array;
    readonly mean_cohens_d: Float64Array;
    readonly mean_roc_auc: Float64Array;
    readonly mean_winner_rank: Float64Array;
    readonly signal_counts_flat: Uint32Array;
    readonly std_roc_auc: Float64Array;
    readonly top18_hit_rate: Float64Array;
    readonly verdict_codes: Uint8Array;
    readonly winner_dominance_rate: Float64Array;
    ensemble_brier_skill_score: number;
    mean_ensemble_brier: number;
    mean_ensemble_log_loss: number;
    mean_ensemble_roc_auc: number;
    mean_ensemble_winner_rank: number;
    num_draws: number;
    num_genes: number;
    overall_top18_hit_rate: number;
    uniform_brier_baseline: number;
    uniform_log_loss_baseline: number;
    verified_draws_count: number;
}

export class HawkesOutputHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly intensities: Float64Array;
}

export class HybridRegimeOptimizationHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    confidence: number;
    stability_index: number;
    readonly optimized_weights: Float64Array;
}

/**
 * Gestionnaire global du cache in-memory de tous les tirages
 */
export class InMemoryDrawStore {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Analyse préalable complète de l'historique d'un tirage (Entropie, Hurst, FFT, Régime)
     */
    analyze_draw(draw_name: string): PriorAnalysisReport;
    /**
     * Insère un nouveau tirage de façon idempotente (Delta Sync unitaire)
     */
    append_single_draw(draw_name: string, timestamp: bigint, winners: Uint8Array, machine: Uint8Array): boolean;
    /**
     * Exécute l'auto-calibration multi-profils OOS complète en une seule passe dans la RAM Rust.
     */
    auto_calibrate_platinum_json(draw_name: string, config_json: string): string;
    /**
     * Amorce (Bootstrap) le cache depuis un payload JSON compact reçu de Supabase
     * Trie chronologiquement et dédoublonne strictement chaque tirage.
     */
    bootstrap_json(json_payload: string): number;
    /**
     * Réinitialise complètement un tirage puis recharge en bloc avec tri chronologique et dédoublonnage.
     * API explicite clear + bulk_load pour synchronisation robuste sans cumul.
     */
    clear_and_reload(json_payload: string, draw_name: string): number;
    /**
     * Réinitialise l'historique d'un tirage spécifique
     */
    clear_draw(draw_name: string): void;
    /**
     * Analyse bivariée des dyades croisées et matrice de transition entre tirage source et cible
     */
    compute_bivariate_dyads_wasm(source_draw: string, target_draw: string, min_z_score: number): WasmBivariateReport;
    /**
     * Calcule le couplage continu d'interconnexion entre deux tirages du store
     * Zéro coupure binaire, poids continu dans ]0.0, 1.0[ selon AGENTS.md
     */
    compute_interdraw_coupling(draw_a: string, draw_b: string): number;
    /**
     * Calcule la propagation d'advection domino pour un tirage cible
     * en exploitant les tirages récents du même réseau
     */
    compute_network_domino_wasm(draw_name: string, damping_gamma: number): WasmDominoResult;
    /**
     * Évalue la calibration empirique out-of-fold et la performance Walk-Forward
     */
    compute_walk_forward_calibration(draw_name: string, window_size: number): WalkForwardReport;
    /**
     * Exécute la boucle EpiGenome-SQ Walk-Forward OOS en lot dans la RAM Rust.
     */
    evaluate_epigenome_walk_forward_json(draw_name: string, config_json: string): string;
    /**
     * Exécute la boucle Walk-Forward Platinum OOS complète en une seule passe dans la RAM Rust.
     */
    evaluate_platinum_walk_forward_json(draw_name: string, config_json: string): string;
    /**
     * Génère un portefeuille de tickets diversifiés (100% calculé en RAM Wasm locale, zéro réseau)
     */
    generate_portfolio(draw_name: string, num_tickets: number): WasmPredictionPortfolio;
    /**
     * Retourne les écarts actuels [1..90] directement depuis la RAM locale en O(1)
     */
    get_current_gaps(draw_name: string): Uint32Array;
    /**
     * Récupère la taille de l'historique en RAM pour un tirage donné
     */
    get_draw_count(draw_name: string): number;
    /**
     * Retourne les fréquences [1..90] directement depuis la RAM locale en O(1)
     */
    get_frequencies(draw_name: string): Uint32Array;
    /**
     * Retourne l'identifiant du réseau ("hebdomadaire", "quotidien" ou "isolated")
     */
    get_network_id(draw_name: string): string;
    constructor();
    /**
     * Reconstruit les index de dédoublonnage de toutes les timelines.
     * À appeler après toute désérialisation pour restaurer l'invariant `seen_draws`.
     */
    rebuild_all_seen_indexes(): void;
}

export class MonteCarloBallStat {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    ball: number;
    mean_score: number;
    p5: number;
    p95: number;
    stability_index: number;
    std_dev: number;
}

export class MonteCarloReportHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get_ball(idx: number): number;
    get_mean(idx: number): number;
    get_p5(idx: number): number;
    get_p95(idx: number): number;
    get_stability_index(idx: number): number;
    get_std_dev(idx: number): number;
    readonly count: number;
}

export class Native25GenePredictionResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    confidence_score: number;
    has_machine_signal: boolean;
    hurst_exponent: number;
    shannon_entropy: number;
    /**
     * 25 poids L1-normalisés effectivement appliqués (indice 22 = 0.0 si sans machine)
     */
    readonly applied_weights: Float64Array;
    /**
     * Matrice aplatie 90 × 25 [ball_idx * 25 + gene_idx], normalisée sur [0, 1]
     */
    readonly gene_matrix_flat: Float64Array;
    readonly scores: Float64Array;
    readonly top_10: Uint8Array;
    readonly top_5: Uint8Array;
}

export class NativePredictionResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    confidence_score: number;
    hurst_exponent: number;
    shannon_entropy: number;
    readonly scores: Float64Array;
    readonly top_10: Uint8Array;
    readonly top_5: Uint8Array;
}

export class NeuralBceOptimizationHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    best_epoch: number;
    early_stopped: boolean;
    readonly best_weights: Float64Array;
    readonly epoch_entropies: Float64Array;
    readonly epoch_grad_norms: Float64Array;
    readonly epoch_train_losses: Float64Array;
    readonly epoch_val_losses: Float64Array;
    readonly last_gradients: Float64Array;
    readonly last_momentum: Float64Array;
}

export class PatternMiningWasmResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    active_cycle_draws_count: number;
    active_cycle_index: number;
    completed_cycles_count: number;
    min_pair_cycles_threshold: number;
    overall_cycle_entropy: number;
    total_cycles: number;
    readonly active_cycle_numbers: Uint8Array;
    readonly ball_cycle_counts: Uint32Array;
    readonly pair_cycle_indices_flat: Uint32Array;
    readonly pair_cycle_offsets: Uint32Array;
    readonly pair_cycle_supports: Uint32Array;
    readonly pair_tuples: Uint32Array;
    readonly same_draw_pair_counts: Uint32Array;
    readonly source_ball_counts: Uint32Array;
    readonly transition_cycle_indices_flat: Uint32Array;
    readonly transition_cycle_offsets: Uint32Array;
    readonly transition_tuples: Uint32Array;
    readonly triplet_cycle_indices_flat: Uint32Array;
    readonly triplet_cycle_offsets: Uint32Array;
    readonly triplet_tuples: Uint32Array;
}

/**
 * Rapport d'analyse préalable de l'historique complet en RAM
 */
export class PriorAnalysisReport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    dominant_period: number;
    hurst_exponent: number;
    shannon_entropy: number;
    spectral_energy: number;
    thermal_volatility: number;
    readonly regime_label: string;
}

export class SimulationResultHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    bankruptcy_draw: number;
    max_drawdown: number;
    net_profit: number;
    profit_factor: number;
    recovery_factor: number;
    roi: number;
    sharpe_ratio: number;
    sortino_ratio: number;
    win_rate: number;
    readonly balances: Float64Array;
    readonly drawdowns: Float64Array;
}

export class SpatialFieldMetricsHpc {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    barycenter_x: number;
    barycenter_y: number;
    density_threshold: number;
    entropy: number;
    readonly gravity_pulls: Float64Array;
    readonly grid_density: Float64Array;
}

/**
 * Analyse spectrale FFT 100% déterministe et vectorisée.
 * Évalue la densité spectrale de puissance (PSD) et identifie la fréquence et période dominante.
 */
export class SpectralAnalysisResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly dominant_frequency: number;
    readonly dominant_period: number;
    readonly energy: number;
    readonly psd: Float64Array;
}

/**
 * Résultat de l'analyse topologique et chaotique
 */
export class TopologicalLyapunovResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly divergence_force: number;
    readonly is_chaotic: boolean;
    readonly lyapunov_exponent: number;
    readonly topological_entropy: number;
}

export class WalkForwardReport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    block_bootstrap_bss_mean: number;
    block_bootstrap_bss_std: number;
    brier_score: number;
    brier_skill_score: number;
    ece: number;
    empirical_reliability_score: number;
    evaluated_windows: number;
    holdout_brier_skill_score: number;
    holdout_draws: number;
    lift_vs_random: number;
    log_loss: number;
    mean_hits: number;
    platt_alpha: number;
    platt_beta: number;
    readonly calibration_quality_label: string;
}

/**
 * Rapport complet d'analyse bivariée des dyades croisées
 */
export class WasmBivariateReport {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get_dyad(index: number): WasmCrossDyad | undefined;
    mean_coupling_z: number;
    total_paired_draws: number;
    readonly dyads_count: number;
    readonly transition_matrix_flat: Float64Array;
}

export class WasmButterflyResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    is_chaotic: boolean;
    lyapunov_exponent: number;
    phase_attractor_x: number;
    phase_attractor_y: number;
    phase_attractor_z: number;
    sensitivity_regime: number;
}

export class WasmChainReactionResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    max_constructive_amplitude: number;
    percolation_density: number;
    readonly avalanche_critical_numbers: Int32Array;
    readonly resonance_spectrum: Float64Array;
}

/**
 * Représentation typée d'une dyade croisée statistiquement significative
 */
export class WasmCrossDyad {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    expected_occurrences: number;
    lift: number;
    occurrences: number;
    significance_score: number;
    source_number: number;
    target_number: number;
    z_score: number;
}

export class WasmDominoResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    static empty(gamma: number): WasmDominoResult;
    readonly domino_energies: Float64Array;
    readonly kinetic_dissipation_rate: number;
    readonly lead_trigger_numbers: Int32Array;
}

export class WasmHeatKernelResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    readonly diffusion_matrix: Float64Array;
    readonly harmonic_centralities: Float64Array;
    readonly trace_energy: number;
}

/**
 * Portefeuille de prédictions multi-tickets diversifiés (anti-monoculture)
 */
export class WasmPredictionPortfolio {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    confidence_score: number;
    diversity_jaccard_distance: number;
    hurst_exponent: number;
    shannon_entropy: number;
    ticket_count: number;
    unique_numbers_covered: number;
    readonly prediction_mode: string;
    readonly scores_flat: Float64Array;
    readonly strategies: string[];
    readonly tickets_flat: Uint8Array;
}

/**
 * Hash FNV-1a déterministe des exports WASM publics du moteur.
 * Le bridge TS compare cette valeur à sa propre liste d'appels attendus.
 * Si les deux divergent, le build CI échoue avant déploiement.
 */
export function abi_hash(): string;

/**
 * Analyse spectrale complète d'un signal temporel (0/1 ou centré).
 * Conforme à la règle Zéro Nombre Magique : les périodes sont dérivées de la résolution spectrale continue.
 */
export function analyze_signal_spectrum(signal: Float64Array): SpectralAnalysisResult;

/**
 * Analyse fractale par lot sur l'ensemble des 90 numéros d'un historique.
 * `history_matrix` est aplati : `num_draws x 5` entiers contenant les numéros gagnants.
 * Retourne un vecteur de 90 éléments contenant les exposants de Hurst respectifs.
 */
export function batch_fractal_hurst_analysis(history_draws: Int32Array, num_draws: number, win_cols: number): Float64Array;

/**
 * 3. Effet Papillon : Exposant de Lyapunov Local et Trajectoire d'Attracteur
 */
export function compute_butterfly_lyapunov_wasm(lag_series: Float64Array, hurst_exponent: number): WasmButterflyResult;

/**
 * 4. Réaction en Chaîne : Résonance d'Interférence Constructive et Potentiel d'Avalanche
 */
export function compute_chain_reaction_resonance_wasm(recent_draws_flat: Int32Array, draws_count: number, source_couplings: Float64Array, num_sources: number): WasmChainReactionResult;

/**
 * Exécute l'autopsie forensique en boucle fermée et la mise à jour continue des poids (SGD / Huber).
 */
export function compute_closed_loop_autopsy_wasm(predicted_numbers: Int32Array, actual_winners: Int32Array, current_weights: Float64Array, algo_contributions_flat: Float64Array, num_algos: number, history_depth: number): ClosedLoopAutopsyResultHpc;

/**
 * Export Wasm pour le calcul de couplage continu d'interconnexion
 */
export function compute_continuous_interdraw_coupling_wasm(freqs_a: Uint32Array, freqs_b: Uint32Array): number;

/**
 * Analyse tensorielle haute performance des cooccurrences inter-tirages en WebAssembly
 *
 * Calcule en mémoire continue contiguë :
 * - La matrice complète des dyades (91 x 91)
 * - Le dénombrement inconditionnel des 4005 paires cibles
 * - Le dénombrement conditionné par la présence des numéros actifs du tirage prédécesseur
 */
export function compute_cooccurrence_tensor_wasm(pred_draws_flat: Int32Array, target_draws_flat: Int32Array, num_draws: number, win_cols: number, active_pred_numbers: Int32Array): CooccurrenceTensorResult;

/**
 * Noyau de Hawkes Croisé Vectorisé en Rust Natif WebAssembly
 *
 * Modélise l'excitation stochastique continue entre tirages au sein d'une famille étanche :
 * lambda_i(t) = mu_i + sum_{l=1}^L exp(-beta * l) * sum_{j in D_pred(t-l)} A_{j, i}
 *
 * # Arguments
 * - `pred_occurrences` : tranche aplatie de `lag_count * win_cols` entiers (numéros 1..90)
 * - `lag_count` : profondeur M des tirages antérieurs du prédécesseur
 * - `win_cols` : 5 numéros par tirage
 * - `target_baseline` : tranche de 91 f64 (intensité de base mu_i)
 * - `coupling_matrix` : tranche aplatie de 91 x 91 f64 (matrice de couplage inter-tirages A_ji)
 * - `beta_decay` : coefficient continu d'amortissement temporel
 */
export function compute_cross_hawkes_kernel(pred_occurrences: Int32Array, lag_count: number, win_cols: number, target_baseline: Float64Array, coupling_matrix: Float64Array, beta_decay: number): CrossHawkesWasmResult;

/**
 * Évalue les candidats cycliques harmoniques en O(N) avec zéro nombre magique
 */
export function compute_cyclic_candidates_hpc(current_gaps: Float64Array, avg_gaps: Float64Array, std_devs: Float64Array, acf_scores: Float64Array, limit_draws: number): CyclicBatchReportHpc;

/**
 * 2. Effet Domino : Advection Cinétique Déterministe et Ondes de Réverbération
 */
export function compute_domino_advection_wasm(history_flat: Int32Array, draws_count: number, damping_gamma: number): WasmDominoResult;

export function compute_epigenome_matrix_continuous_wasm(raw_epistasis_flat: Float64Array, epistasis_samples_flat: Float64Array, lineage_weights_flat: Float64Array, num_lineage: number, initial_weights: Float64Array, arm_ids: Uint8Array, proof_credibilities: Float64Array, proof_scores: Float64Array, base_analysis_signals: Float64Array, forced_zero_flags: Uint8Array, num_genes: number, hurst: number, entropy_norm: number, total_evidence_units: number): EpigenomeMatrixWasmResult;

export function compute_epigenome_matrix_wasm(raw_epistasis_flat: Float64Array, epistasis_samples_flat: Float64Array, lineage_weights_flat: Float64Array, num_lineage: number, initial_weights: Float64Array, arm_ids: Uint8Array, proof_flags: Uint8Array, proof_scores: Float64Array, base_analysis_signals: Float64Array, forced_zero_flags: Uint8Array, num_genes: number, hurst: number, entropy_norm: number, total_evidence_units: number): EpigenomeMatrixWasmResult;

/**
 * Calcule la Transformée de Fourier Rapide (FFT) via `rustfft` sur une tranche de signal `&[f64]`.
 * Applique un fenêtrage de Hann continu C^∞ pour éliminer les discontinuités spectrales de bord.
 */
export function compute_fft_power_spectrum(signal: Float64Array): Float64Array;

/**
 * Calcule en O(N) les fréquences exactes des 90 numéros sur une tranche aplatie de tirages.
 * Retourne un vecteur de taille 91 où l'index `n` (1..=90) contient le nombre d'apparitions.
 */
export function compute_frequency_counts_wasm(flat_draws: Int32Array, num_draws: number, win_cols: number): Int32Array;

export function compute_gap_range_analysis_wasm(chrono_draws_flat: Int32Array, num_draws: number, win_cols: number): GapRangeAnalysisWasmResult;

/**
 * Évaluation Walk-Forward strictement hors-échantillon (zéro fuite future) :
 * à chaque tirage `t` dans `[total_draws - eval_count, total_draws - 1]`,
 * le modèle est entraîné uniquement sur le préfixe `0..t` puis scoré sur `t`.
 */
export function compute_gap_range_walk_forward_wasm(chrono_draws_flat: Int32Array, num_draws: number, win_cols: number, window_size: number): GapRangeWalkForwardWasmResult;

/**
 * Exécute l'autopsie complète 90×K sur un tirage unique en mémoire contiguë.
 *
 * - `matrix_flat`: matrice [90 * num_genes] normalisée dans [0, 1] (row-major : boule 1..90)
 * - `ensemble_scores`: vecteur optionnel de longueur 90 (si vide, calculé par combinaison pondérée)
 * - `weights`: vecteur optionnel de poids par gène [num_genes]
 * - `actual_winners`: boules gagnantes réelles (1..90)
 */
export function compute_gene_autopsy_90_wasm(matrix_flat: Float64Array, ensemble_scores: Float64Array, weights: Float64Array, actual_winners: Uint8Array, num_genes: number): GeneAutopsy90WasmResult;

/**
 * Évaluation longitudinale et Walk-Forward hors échantillon sur une séquence chronologique
 * de N tirages isolés d'un même tirage ou réseau fermé (`N × 90 × num_genes`).
 */
export function compute_gene_walk_forward_wasm(matrices_flat: Float64Array, winners_flat: Uint8Array, weights_flat: Float64Array, verified_flags: Uint8Array, num_draws: number, num_genes: number): GeneWalkForwardWasmResult;

/**
 * 1. Effet de Cascade : Noyau de Chaleur de Graphe (Graph Heat Kernel exp(-tL))
 * Résout K_t = exp(-t * L) où L = I - D^{-1/2} W D^{-1/2} est le Laplacien normalisé symétrique.
 * Utilise une approximation polynomiale de Taylor avec normalisation stochastique continue.
 */
export function compute_graph_heat_kernel_wasm(weights_flat: Float64Array, n: number, diffusion_time_t: number): WasmHeatKernelResult;

/**
 * Calcule l'intensité exacte du processus de Hawkes auto-excité pour les 90 numéros
 */
export function compute_hawkes_intensity_hpc(flat_history: Int32Array, num_draws: number, avg_gaps: Float64Array): HawkesOutputHpc;

export function compute_hedge_fixed_share_step_wasm(current_weights: Float64Array, channel_losses: Float64Array, prior_weights: Float64Array, forced_zero_flags: Uint8Array, horizon_t: number): Float64Array;

/**
 * Calcule l'allocation optimale des poids selon le régime fractal/entropique (remplace `hybrid-prediction` Cloud).
 */
export function compute_hybrid_regime_weights_wasm(base_weights: Float64Array, channel_types: Int32Array, hurst: number, entropy_norm: number, volatility_norm: number, history_depth: number): HybridRegimeOptimizationHpc;

/**
 * Divergence Kullback-Leibler continue sur Simplex 90D
 */
export function compute_kl_divergence_hpc(p_base: Float64Array, p_sim: Float64Array): number;

/**
 * Calcule la matrice de transition stochastique de Markov (90 x 90)
 * à partir d'une tranche d'historique aplatie (num_draws x win_cols).
 *
 * 100% Déterministe et sans allocation dans la boucle critique.
 */
export function compute_markov_transition_matrix_wasm(history_draws: Int32Array, num_draws: number, win_cols: number, num_states: number): Float64Array;

/**
 * PMI (Pointwise Mutual Information) lissé de Laplace pour les 4005 paires.
 *
 * Remplace les comptages bruts par une mesure d'association normalisée :
 * PMI(i,j) = ln[ P_smoothed(i,j) / (P_smoothed(i) * P_smoothed(j)) ]
 * avec lissage alpha = nombre moyen de paires par cellule (dérivé des données).
 */
export function compute_pair_pmi_wasm(pred_draws_flat: Int32Array, target_draws_flat: Int32Array, num_draws: number, win_cols: number, active_pred_numbers: Int32Array): Float64Array;

/**
 * Calcule l'Exposant de Hurst Robuste H via l'analyse R/S adaptative (Rescaled Range)
 *
 * Propriétés mathématiques :
 * - H > 0.5 : Régime persistant / mémoire longue (tendance)
 * - H = 0.5 : Mouvement brownien standard (bruit blanc)
 * - H < 0.5 : Régime anti-persistant (retour à la moyenne)
 *
 * Zéro nombre magique : les échelles temporelles sont calculées continûment selon
 * la taille du signal et la volatilité locale.
 */
export function compute_robust_hurst_wasm(signal: Float64Array): number;

export function compute_sequence_order_metrics_wasm(seq_a: Uint32Array, seq_b: Uint32Array): Float64Array;

/**
 * Calcule le champ spatial complet (densité, puits de gravité, barycentre, seuil Probit)
 */
export function compute_spatial_grid_hpc(flat_draws: Int32Array, num_draws: number): SpatialFieldMetricsHpc;

/**
 * Calcule l'Exposant de Lyapunov $\lambda$ et la dynamique topologique continue
 * sur une séquence d'historique aplatie (num_draws x win_cols).
 *
 * $\lambda = \frac{1}{K} \sum_{k=0}^{K-1} \ln(D_{topologique}(t_k, t_{k+1}) + 1e-4)$
 *
 * Permet d'adapter dynamiquement les coefficients d'apprentissage et de pénalité :
 * - $\lambda > 0$ : Régime chaotique / divergent
 * - $\lambda \le 0$ : Régime d'attracteur régulier / convergent
 */
export function compute_topological_lyapunov_wasm(history_draws: Int32Array, num_draws: number, win_cols: number, horizon_limit: number): TopologicalLyapunovResult;

/**
 * Produit scalaire de deux vecteurs vectorisé (SIMD / auto-vectorisation LLVM)
 */
export function dot_product_f64(a: Float64Array, b: Float64Array): number;

/**
 * Version sémantique du moteur Rust, extraite de Cargo.toml à la compilation.
 * Permet au bridge TS de vérifier la cohérence binaire/source.
 */
export function engine_version(): string;

/**
 * Point d'entrée d'initialisation du module WebAssembly
 */
export function init_engine(): void;

export function mine_cycle_patterns_wasm(chrono_draws_flat: Int32Array, num_draws: number, win_cols: number, cycle_length: number, min_support_override: number, include_transitions: boolean): PatternMiningWasmResult;

/**
 * Rétropropagation BCE 5/90 multi-labels native en Rust/WASM avec Early Stopping Walk-Forward.
 */
export function optimize_neural_weights_bce_wasm(train_features_flat: Float64Array, train_targets_flat: Float64Array, val_features_flat: Float64Array, val_targets_flat: Float64Array, init_weights: Float64Array, credibility: Float64Array, locked_zero: Uint8Array, num_train: number, num_val: number, k_algos: number, epochs: number, learning_rate: number, momentum: number, l2_reg: number): NeuralBceOptimizationHpc;

/**
 * Évalue les probabilités d'état futur par projection Markovienne d'ordre 1
 * sur le dernier tirage gagnant `last_draw_numbers` (5 entiers).
 */
export function project_markov_next_state(transition_matrix: Float64Array, last_draw: Int32Array, num_states: number): Float64Array;

/**
 * Exécute l'optimisation par colonie de fourmis (ACS) en mémoire contiguë Rust/WASM.
 */
export function run_aco_optimization_wasm(flat_history: Int32Array, num_draws: number, win_cols: number, ants_count: number, generations: number, alpha: number, beta: number, rho: number, q0: number, bias_targets: Int32Array, seed: bigint): AcoResultHpc;

/**
 * Stress Test Monte Carlo HPC à haute densité d'itérations
 */
export function run_monte_carlo_whatif_hpc(base_matrix: Float64Array, k_algos: number, base_weights: Float64Array, iterations: number, noise_std_dev: number, seed: bigint): MonteCarloReportHpc;

/**
 * Pipeline natif complet à 25 gènes canoniques exécuté en mémoire contiguë.
 */
export function run_native_25_gene_prediction_pipeline(flat_winners: Uint8Array, flat_machine: Uint8Array, num_draws: number, weights_25: Float64Array, has_machine: boolean): Native25GenePredictionResult;

/**
 * Pipeline de prédiction local rétro-compatible exécuté en RAM contiguë (exploite désormais fréquence, écart, Markov et Hurst).
 */
export function run_native_prediction_pipeline(flat_winners: Uint8Array, num_draws: number, frequency_weight: number, gap_weight: number, markov_weight: number, hurst_weight: number): NativePredictionResult;

/**
 * Évalue le moteur financier de backtest en O(N) déterministe avec zéro allocation intermédiaire.
 */
export function run_simulation_hpc(hits_history: Int32Array, confidences: Float64Array, multipliers: Float64Array, strategy_code: number, initial_bankroll: number, unit_bet: number): SimulationResultHpc;

export function score_epigenome_walk_forward_step_calibrated_wasm(plugin_scores_flat: Float64Array, epi_weights: Float64Array, base_weights: Float64Array, num_genes: number, actual_winners: Uint8Array, tau_epi: number, tau_base: number): EpigenomeWalkForwardWasmResult;

export function score_epigenome_walk_forward_step_wasm(plugin_scores_flat: Float64Array, epi_weights: Float64Array, base_weights: Float64Array, num_genes: number, actual_winners: Uint8Array): EpigenomeWalkForwardWasmResult;

/**
 * Optimisation Combinatoire par Recuit Simulé (Simulated Annealing) Haute Performance
 *
 * Explore l'espace d'états discret des combinaisons de 5 numéros parmi le pool de candidats
 * avec un calendrier de refroidissement continu Boltzmann : T_{k+1} = T_k * alpha.
 *
 * 100% Déterministe via seed LCG canonique, garantit zéro allocation dans la boucle critique.
 */
export function solve_combinatorial_annealing_wasm(candidate_pool: Int32Array, scores_91: Float64Array, affinity_matrix: Float64Array, initial_temperature: number, cooling_rate: number, min_temperature: number, iterations_per_temp: number, deterministic_seed: bigint): AnnealingOptimizationResult;

/**
 * Export WASM (binding fin) : optimise les poids de stacking L2 sur sorties OOF aplaties.
 *
 * Layout `oof_flat` : [sample][channel][91] (indice 0 inutilisé)
 * Layout `targets_flat` : [sample][91] (1.0 = numéro sorti, 0.0 sinon)
 * Retourne les K poids du simplexe (somme = 1.0).
 */
export function stack_channel_weights_wasm(oof_flat: Float64Array, targets_flat: Float64Array, num_channels: number, num_samples: number): Float64Array;

/**
 * Scoring tensoriel rapide des 90 numéros : Matrix (90 x F) * Weights (F x 1)
 */
export function tensor_score_wasm(features_flat: Float64Array, weights: Float64Array, num_numbers: number, num_features: number): Float64Array;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_acoresulthpc_free: (a: number, b: number) => void;
    readonly __wbg_annealingoptimizationresult_free: (a: number, b: number) => void;
    readonly __wbg_closedloopautopsyresulthpc_free: (a: number, b: number) => void;
    readonly __wbg_cooccurrencetensorresult_free: (a: number, b: number) => void;
    readonly __wbg_crosshawkeswasmresult_free: (a: number, b: number) => void;
    readonly __wbg_cyclicbatchreporthpc_free: (a: number, b: number) => void;
    readonly __wbg_cycliccandidatehpc_free: (a: number, b: number) => void;
    readonly __wbg_epigenomematrixwasmresult_free: (a: number, b: number) => void;
    readonly __wbg_epigenomewalkforwardwasmresult_free: (a: number, b: number) => void;
    readonly __wbg_gaprangeanalysiswasmresult_free: (a: number, b: number) => void;
    readonly __wbg_gaprangewalkforwardwasmresult_free: (a: number, b: number) => void;
    readonly __wbg_geneautopsy90wasmresult_free: (a: number, b: number) => void;
    readonly __wbg_genewalkforwardwasmresult_free: (a: number, b: number) => void;
    readonly __wbg_get_acoresulthpc_best_score: (a: number) => number;
    readonly __wbg_get_acoresulthpc_confidence: (a: number) => number;
    readonly __wbg_get_acoresulthpc_generations_run: (a: number) => number;
    readonly __wbg_get_acoresulthpc_pheromone_density: (a: number) => number;
    readonly __wbg_get_closedloopautopsyresulthpc_brier_score: (a: number) => number;
    readonly __wbg_get_closedloopautopsyresulthpc_divergence_metric: (a: number) => number;
    readonly __wbg_get_closedloopautopsyresulthpc_exact_hits: (a: number) => number;
    readonly __wbg_get_closedloopautopsyresulthpc_near_misses: (a: number) => number;
    readonly __wbg_get_closedloopautopsyresulthpc_rmse: (a: number) => number;
    readonly __wbg_get_closedloopautopsyresulthpc_wasserstein_distance: (a: number) => number;
    readonly __wbg_get_cycliccandidatehpc_ball: (a: number) => number;
    readonly __wbg_get_cycliccandidatehpc_hazard_rate: (a: number) => number;
    readonly __wbg_get_cycliccandidatehpc_phase_angle_deg: (a: number) => number;
    readonly __wbg_get_cycliccandidatehpc_phase_resonance: (a: number) => number;
    readonly __wbg_get_cycliccandidatehpc_quality_factor: (a: number) => number;
    readonly __wbg_get_cycliccandidatehpc_score: (a: number) => number;
    readonly __wbg_get_epigenomematrixwasmresult_num_genes: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_auc_base: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_auc_epi: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_brier_base: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_brier_epi: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_expected_hits_top5_base: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_expected_hits_top5_epi: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_hits_top10_base: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_hits_top10_epi: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_hits_top5_base: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_hits_top5_epi: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_log_loss_base: (a: number) => number;
    readonly __wbg_get_epigenomewalkforwardwasmresult_log_loss_epi: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_expected_next_mean: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_kl_m1: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_kl_m2: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_selection_confidence: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_ticket_stouffer_z: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_total_analyzed_draws: (a: number) => number;
    readonly __wbg_get_gaprangeanalysiswasmresult_wasserstein_bandwidth: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_avg_balls_covered_per_draw: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_avg_selection_hits_per_draw: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_brier_skill_score: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_eval_count: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_h0_brier_score: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_mean_brier_score: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_min_train_draws: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_selection_at_least_one_hit_rate: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_top1_h0_chance_rate: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_top1_success_rate: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_top3_ball_coverage_rate: (a: number) => number;
    readonly __wbg_get_gaprangewalkforwardwasmresult_top3_h0_chance_rate: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_ensemble_roc_auc: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_evaluated_balls_count: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_gene_count: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_non_winners_count: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_top18_ensemble_hits: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_winner_mean_ensemble_rank: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_winners_count: (a: number) => number;
    readonly __wbg_get_geneautopsy90wasmresult_zero_variance_gene_count: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_ensemble_brier_skill_score: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_mean_ensemble_brier: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_mean_ensemble_log_loss: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_mean_ensemble_roc_auc: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_mean_ensemble_winner_rank: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_num_draws: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_num_genes: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_overall_top18_hit_rate: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_uniform_brier_baseline: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_uniform_log_loss_baseline: (a: number) => number;
    readonly __wbg_get_genewalkforwardwasmresult_verified_draws_count: (a: number) => number;
    readonly __wbg_get_hybridregimeoptimizationhpc_confidence: (a: number) => number;
    readonly __wbg_get_hybridregimeoptimizationhpc_stability_index: (a: number) => number;
    readonly __wbg_get_montecarloballstat_ball: (a: number) => number;
    readonly __wbg_get_montecarloballstat_mean_score: (a: number) => number;
    readonly __wbg_get_montecarloballstat_p5: (a: number) => number;
    readonly __wbg_get_montecarloballstat_p95: (a: number) => number;
    readonly __wbg_get_montecarloballstat_stability_index: (a: number) => number;
    readonly __wbg_get_montecarloballstat_std_dev: (a: number) => number;
    readonly __wbg_get_native25genepredictionresult_confidence_score: (a: number) => number;
    readonly __wbg_get_native25genepredictionresult_has_machine_signal: (a: number) => number;
    readonly __wbg_get_native25genepredictionresult_hurst_exponent: (a: number) => number;
    readonly __wbg_get_native25genepredictionresult_shannon_entropy: (a: number) => number;
    readonly __wbg_get_nativepredictionresult_confidence_score: (a: number) => number;
    readonly __wbg_get_nativepredictionresult_hurst_exponent: (a: number) => number;
    readonly __wbg_get_nativepredictionresult_shannon_entropy: (a: number) => number;
    readonly __wbg_get_neuralbceoptimizationhpc_best_epoch: (a: number) => number;
    readonly __wbg_get_neuralbceoptimizationhpc_early_stopped: (a: number) => number;
    readonly __wbg_get_patternminingwasmresult_active_cycle_draws_count: (a: number) => number;
    readonly __wbg_get_patternminingwasmresult_active_cycle_index: (a: number) => number;
    readonly __wbg_get_patternminingwasmresult_completed_cycles_count: (a: number) => number;
    readonly __wbg_get_patternminingwasmresult_min_pair_cycles_threshold: (a: number) => number;
    readonly __wbg_get_patternminingwasmresult_overall_cycle_entropy: (a: number) => number;
    readonly __wbg_get_patternminingwasmresult_total_cycles: (a: number) => number;
    readonly __wbg_get_prioranalysisreport_dominant_period: (a: number) => number;
    readonly __wbg_get_prioranalysisreport_hurst_exponent: (a: number) => number;
    readonly __wbg_get_prioranalysisreport_shannon_entropy: (a: number) => number;
    readonly __wbg_get_prioranalysisreport_spectral_energy: (a: number) => number;
    readonly __wbg_get_prioranalysisreport_thermal_volatility: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_bankruptcy_draw: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_max_drawdown: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_net_profit: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_profit_factor: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_recovery_factor: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_roi: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_sharpe_ratio: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_sortino_ratio: (a: number) => number;
    readonly __wbg_get_simulationresulthpc_win_rate: (a: number) => number;
    readonly __wbg_get_spatialfieldmetricshpc_barycenter_x: (a: number) => number;
    readonly __wbg_get_spatialfieldmetricshpc_barycenter_y: (a: number) => number;
    readonly __wbg_get_spatialfieldmetricshpc_density_threshold: (a: number) => number;
    readonly __wbg_get_spatialfieldmetricshpc_entropy: (a: number) => number;
    readonly __wbg_get_walkforwardreport_block_bootstrap_bss_mean: (a: number) => number;
    readonly __wbg_get_walkforwardreport_block_bootstrap_bss_std: (a: number) => number;
    readonly __wbg_get_walkforwardreport_brier_score: (a: number) => number;
    readonly __wbg_get_walkforwardreport_brier_skill_score: (a: number) => number;
    readonly __wbg_get_walkforwardreport_ece: (a: number) => number;
    readonly __wbg_get_walkforwardreport_empirical_reliability_score: (a: number) => number;
    readonly __wbg_get_walkforwardreport_evaluated_windows: (a: number) => number;
    readonly __wbg_get_walkforwardreport_holdout_brier_skill_score: (a: number) => number;
    readonly __wbg_get_walkforwardreport_holdout_draws: (a: number) => number;
    readonly __wbg_get_walkforwardreport_lift_vs_random: (a: number) => number;
    readonly __wbg_get_walkforwardreport_log_loss: (a: number) => number;
    readonly __wbg_get_walkforwardreport_mean_hits: (a: number) => number;
    readonly __wbg_get_walkforwardreport_platt_alpha: (a: number) => number;
    readonly __wbg_get_walkforwardreport_platt_beta: (a: number) => number;
    readonly __wbg_get_wasmbivariatereport_mean_coupling_z: (a: number) => number;
    readonly __wbg_get_wasmbivariatereport_total_paired_draws: (a: number) => number;
    readonly __wbg_get_wasmbutterflyresult_is_chaotic: (a: number) => number;
    readonly __wbg_get_wasmbutterflyresult_lyapunov_exponent: (a: number) => number;
    readonly __wbg_get_wasmbutterflyresult_phase_attractor_x: (a: number) => number;
    readonly __wbg_get_wasmbutterflyresult_phase_attractor_y: (a: number) => number;
    readonly __wbg_get_wasmbutterflyresult_phase_attractor_z: (a: number) => number;
    readonly __wbg_get_wasmbutterflyresult_sensitivity_regime: (a: number) => number;
    readonly __wbg_get_wasmchainreactionresult_max_constructive_amplitude: (a: number) => number;
    readonly __wbg_get_wasmchainreactionresult_percolation_density: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_expected_occurrences: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_lift: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_occurrences: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_significance_score: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_source_number: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_target_number: (a: number) => number;
    readonly __wbg_get_wasmcrossdyad_z_score: (a: number) => number;
    readonly __wbg_get_wasmpredictionportfolio_confidence_score: (a: number) => number;
    readonly __wbg_get_wasmpredictionportfolio_diversity_jaccard_distance: (a: number) => number;
    readonly __wbg_get_wasmpredictionportfolio_hurst_exponent: (a: number) => number;
    readonly __wbg_get_wasmpredictionportfolio_shannon_entropy: (a: number) => number;
    readonly __wbg_get_wasmpredictionportfolio_ticket_count: (a: number) => number;
    readonly __wbg_get_wasmpredictionportfolio_unique_numbers_covered: (a: number) => number;
    readonly __wbg_hawkesoutputhpc_free: (a: number, b: number) => void;
    readonly __wbg_hybridregimeoptimizationhpc_free: (a: number, b: number) => void;
    readonly __wbg_inmemorydrawstore_free: (a: number, b: number) => void;
    readonly __wbg_montecarloballstat_free: (a: number, b: number) => void;
    readonly __wbg_montecarloreporthpc_free: (a: number, b: number) => void;
    readonly __wbg_native25genepredictionresult_free: (a: number, b: number) => void;
    readonly __wbg_nativepredictionresult_free: (a: number, b: number) => void;
    readonly __wbg_neuralbceoptimizationhpc_free: (a: number, b: number) => void;
    readonly __wbg_patternminingwasmresult_free: (a: number, b: number) => void;
    readonly __wbg_prioranalysisreport_free: (a: number, b: number) => void;
    readonly __wbg_set_acoresulthpc_best_score: (a: number, b: number) => void;
    readonly __wbg_set_acoresulthpc_confidence: (a: number, b: number) => void;
    readonly __wbg_set_acoresulthpc_generations_run: (a: number, b: number) => void;
    readonly __wbg_set_acoresulthpc_pheromone_density: (a: number, b: number) => void;
    readonly __wbg_set_closedloopautopsyresulthpc_brier_score: (a: number, b: number) => void;
    readonly __wbg_set_closedloopautopsyresulthpc_divergence_metric: (a: number, b: number) => void;
    readonly __wbg_set_closedloopautopsyresulthpc_exact_hits: (a: number, b: number) => void;
    readonly __wbg_set_closedloopautopsyresulthpc_near_misses: (a: number, b: number) => void;
    readonly __wbg_set_closedloopautopsyresulthpc_rmse: (a: number, b: number) => void;
    readonly __wbg_set_closedloopautopsyresulthpc_wasserstein_distance: (a: number, b: number) => void;
    readonly __wbg_set_cycliccandidatehpc_ball: (a: number, b: number) => void;
    readonly __wbg_set_cycliccandidatehpc_hazard_rate: (a: number, b: number) => void;
    readonly __wbg_set_cycliccandidatehpc_phase_angle_deg: (a: number, b: number) => void;
    readonly __wbg_set_cycliccandidatehpc_phase_resonance: (a: number, b: number) => void;
    readonly __wbg_set_cycliccandidatehpc_quality_factor: (a: number, b: number) => void;
    readonly __wbg_set_cycliccandidatehpc_score: (a: number, b: number) => void;
    readonly __wbg_set_epigenomematrixwasmresult_num_genes: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_auc_base: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_auc_epi: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_brier_base: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_brier_epi: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_expected_hits_top5_base: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_expected_hits_top5_epi: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_hits_top10_base: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_hits_top10_epi: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_hits_top5_base: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_hits_top5_epi: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_log_loss_base: (a: number, b: number) => void;
    readonly __wbg_set_epigenomewalkforwardwasmresult_log_loss_epi: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_expected_next_mean: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_kl_m1: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_kl_m2: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_selection_confidence: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_ticket_stouffer_z: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_total_analyzed_draws: (a: number, b: number) => void;
    readonly __wbg_set_gaprangeanalysiswasmresult_wasserstein_bandwidth: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_avg_balls_covered_per_draw: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_avg_selection_hits_per_draw: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_brier_skill_score: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_eval_count: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_h0_brier_score: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_mean_brier_score: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_min_train_draws: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_selection_at_least_one_hit_rate: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_top1_h0_chance_rate: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_top1_success_rate: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_top3_ball_coverage_rate: (a: number, b: number) => void;
    readonly __wbg_set_gaprangewalkforwardwasmresult_top3_h0_chance_rate: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_ensemble_roc_auc: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_evaluated_balls_count: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_gene_count: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_non_winners_count: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_top18_ensemble_hits: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_winner_mean_ensemble_rank: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_winners_count: (a: number, b: number) => void;
    readonly __wbg_set_geneautopsy90wasmresult_zero_variance_gene_count: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_ensemble_brier_skill_score: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_mean_ensemble_brier: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_mean_ensemble_log_loss: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_mean_ensemble_roc_auc: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_mean_ensemble_winner_rank: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_num_draws: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_num_genes: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_overall_top18_hit_rate: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_uniform_brier_baseline: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_uniform_log_loss_baseline: (a: number, b: number) => void;
    readonly __wbg_set_genewalkforwardwasmresult_verified_draws_count: (a: number, b: number) => void;
    readonly __wbg_set_hybridregimeoptimizationhpc_confidence: (a: number, b: number) => void;
    readonly __wbg_set_hybridregimeoptimizationhpc_stability_index: (a: number, b: number) => void;
    readonly __wbg_set_montecarloballstat_ball: (a: number, b: number) => void;
    readonly __wbg_set_montecarloballstat_mean_score: (a: number, b: number) => void;
    readonly __wbg_set_montecarloballstat_p5: (a: number, b: number) => void;
    readonly __wbg_set_montecarloballstat_p95: (a: number, b: number) => void;
    readonly __wbg_set_montecarloballstat_stability_index: (a: number, b: number) => void;
    readonly __wbg_set_montecarloballstat_std_dev: (a: number, b: number) => void;
    readonly __wbg_set_native25genepredictionresult_confidence_score: (a: number, b: number) => void;
    readonly __wbg_set_native25genepredictionresult_has_machine_signal: (a: number, b: number) => void;
    readonly __wbg_set_native25genepredictionresult_hurst_exponent: (a: number, b: number) => void;
    readonly __wbg_set_native25genepredictionresult_shannon_entropy: (a: number, b: number) => void;
    readonly __wbg_set_nativepredictionresult_confidence_score: (a: number, b: number) => void;
    readonly __wbg_set_nativepredictionresult_hurst_exponent: (a: number, b: number) => void;
    readonly __wbg_set_nativepredictionresult_shannon_entropy: (a: number, b: number) => void;
    readonly __wbg_set_neuralbceoptimizationhpc_best_epoch: (a: number, b: number) => void;
    readonly __wbg_set_neuralbceoptimizationhpc_early_stopped: (a: number, b: number) => void;
    readonly __wbg_set_patternminingwasmresult_active_cycle_draws_count: (a: number, b: number) => void;
    readonly __wbg_set_patternminingwasmresult_active_cycle_index: (a: number, b: number) => void;
    readonly __wbg_set_patternminingwasmresult_completed_cycles_count: (a: number, b: number) => void;
    readonly __wbg_set_patternminingwasmresult_min_pair_cycles_threshold: (a: number, b: number) => void;
    readonly __wbg_set_patternminingwasmresult_overall_cycle_entropy: (a: number, b: number) => void;
    readonly __wbg_set_patternminingwasmresult_total_cycles: (a: number, b: number) => void;
    readonly __wbg_set_prioranalysisreport_dominant_period: (a: number, b: number) => void;
    readonly __wbg_set_prioranalysisreport_hurst_exponent: (a: number, b: number) => void;
    readonly __wbg_set_prioranalysisreport_shannon_entropy: (a: number, b: number) => void;
    readonly __wbg_set_prioranalysisreport_spectral_energy: (a: number, b: number) => void;
    readonly __wbg_set_prioranalysisreport_thermal_volatility: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_bankruptcy_draw: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_max_drawdown: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_net_profit: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_profit_factor: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_recovery_factor: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_roi: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_sharpe_ratio: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_sortino_ratio: (a: number, b: number) => void;
    readonly __wbg_set_simulationresulthpc_win_rate: (a: number, b: number) => void;
    readonly __wbg_set_spatialfieldmetricshpc_barycenter_x: (a: number, b: number) => void;
    readonly __wbg_set_spatialfieldmetricshpc_barycenter_y: (a: number, b: number) => void;
    readonly __wbg_set_spatialfieldmetricshpc_density_threshold: (a: number, b: number) => void;
    readonly __wbg_set_spatialfieldmetricshpc_entropy: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_block_bootstrap_bss_mean: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_block_bootstrap_bss_std: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_brier_score: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_brier_skill_score: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_ece: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_empirical_reliability_score: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_evaluated_windows: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_holdout_brier_skill_score: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_holdout_draws: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_lift_vs_random: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_log_loss: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_mean_hits: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_platt_alpha: (a: number, b: number) => void;
    readonly __wbg_set_walkforwardreport_platt_beta: (a: number, b: number) => void;
    readonly __wbg_set_wasmbivariatereport_mean_coupling_z: (a: number, b: number) => void;
    readonly __wbg_set_wasmbivariatereport_total_paired_draws: (a: number, b: number) => void;
    readonly __wbg_set_wasmbutterflyresult_is_chaotic: (a: number, b: number) => void;
    readonly __wbg_set_wasmbutterflyresult_lyapunov_exponent: (a: number, b: number) => void;
    readonly __wbg_set_wasmbutterflyresult_phase_attractor_x: (a: number, b: number) => void;
    readonly __wbg_set_wasmbutterflyresult_phase_attractor_y: (a: number, b: number) => void;
    readonly __wbg_set_wasmbutterflyresult_phase_attractor_z: (a: number, b: number) => void;
    readonly __wbg_set_wasmbutterflyresult_sensitivity_regime: (a: number, b: number) => void;
    readonly __wbg_set_wasmchainreactionresult_max_constructive_amplitude: (a: number, b: number) => void;
    readonly __wbg_set_wasmchainreactionresult_percolation_density: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_expected_occurrences: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_lift: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_occurrences: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_significance_score: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_source_number: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_target_number: (a: number, b: number) => void;
    readonly __wbg_set_wasmcrossdyad_z_score: (a: number, b: number) => void;
    readonly __wbg_set_wasmpredictionportfolio_confidence_score: (a: number, b: number) => void;
    readonly __wbg_set_wasmpredictionportfolio_diversity_jaccard_distance: (a: number, b: number) => void;
    readonly __wbg_set_wasmpredictionportfolio_hurst_exponent: (a: number, b: number) => void;
    readonly __wbg_set_wasmpredictionportfolio_shannon_entropy: (a: number, b: number) => void;
    readonly __wbg_set_wasmpredictionportfolio_ticket_count: (a: number, b: number) => void;
    readonly __wbg_set_wasmpredictionportfolio_unique_numbers_covered: (a: number, b: number) => void;
    readonly __wbg_simulationresulthpc_free: (a: number, b: number) => void;
    readonly __wbg_spatialfieldmetricshpc_free: (a: number, b: number) => void;
    readonly __wbg_spectralanalysisresult_free: (a: number, b: number) => void;
    readonly __wbg_topologicallyapunovresult_free: (a: number, b: number) => void;
    readonly __wbg_walkforwardreport_free: (a: number, b: number) => void;
    readonly __wbg_wasmbivariatereport_free: (a: number, b: number) => void;
    readonly __wbg_wasmbutterflyresult_free: (a: number, b: number) => void;
    readonly __wbg_wasmchainreactionresult_free: (a: number, b: number) => void;
    readonly __wbg_wasmcrossdyad_free: (a: number, b: number) => void;
    readonly __wbg_wasmdominoresult_free: (a: number, b: number) => void;
    readonly __wbg_wasmheatkernelresult_free: (a: number, b: number) => void;
    readonly __wbg_wasmpredictionportfolio_free: (a: number, b: number) => void;
    readonly abi_hash: (a: number) => void;
    readonly acoresulthpc_best_numbers: (a: number, b: number) => void;
    readonly analyze_signal_spectrum: (a: number, b: number) => number;
    readonly annealingoptimizationresult_best_combination: (a: number, b: number) => void;
    readonly annealingoptimizationresult_best_energy: (a: number) => number;
    readonly annealingoptimizationresult_iterations_run: (a: number) => number;
    readonly batch_fractal_hurst_analysis: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly closedloopautopsyresulthpc_updated_weights: (a: number, b: number) => void;
    readonly compute_butterfly_lyapunov_wasm: (a: number, b: number, c: number) => number;
    readonly compute_chain_reaction_resonance_wasm: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly compute_closed_loop_autopsy_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly compute_continuous_interdraw_coupling_wasm: (a: number, b: number, c: number, d: number) => number;
    readonly compute_cooccurrence_tensor_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly compute_cross_hawkes_kernel: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly compute_cyclic_candidates_hpc: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly compute_domino_advection_wasm: (a: number, b: number, c: number, d: number) => number;
    readonly compute_epigenome_matrix_continuous_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number) => number;
    readonly compute_epigenome_matrix_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number, v: number, w: number) => number;
    readonly compute_fft_power_spectrum: (a: number, b: number, c: number) => void;
    readonly compute_frequency_counts_wasm: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly compute_gap_range_analysis_wasm: (a: number, b: number, c: number, d: number) => number;
    readonly compute_gap_range_walk_forward_wasm: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly compute_gene_autopsy_90_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly compute_gene_walk_forward_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => number;
    readonly compute_graph_heat_kernel_wasm: (a: number, b: number, c: number, d: number) => number;
    readonly compute_hawkes_intensity_hpc: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly compute_hedge_fixed_share_step_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly compute_hybrid_regime_weights_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly compute_kl_divergence_hpc: (a: number, b: number, c: number, d: number) => number;
    readonly compute_markov_transition_matrix_wasm: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly compute_pair_pmi_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => void;
    readonly compute_robust_hurst_wasm: (a: number, b: number) => number;
    readonly compute_sequence_order_metrics_wasm: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly compute_spatial_grid_hpc: (a: number, b: number, c: number) => number;
    readonly compute_topological_lyapunov_wasm: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly cooccurrencetensorresult_conditioned_pair_hits: (a: number, b: number) => void;
    readonly cooccurrencetensorresult_dyad_matrix: (a: number, b: number) => void;
    readonly cooccurrencetensorresult_target_pair_hits: (a: number, b: number) => void;
    readonly cooccurrencetensorresult_total_pairs_evaluated: (a: number) => number;
    readonly crosshawkeswasmresult_intensities: (a: number, b: number) => void;
    readonly crosshawkeswasmresult_lag_excitations: (a: number, b: number) => void;
    readonly crosshawkeswasmresult_net_excitations: (a: number, b: number) => void;
    readonly crosshawkeswasmresult_total_energy: (a: number) => number;
    readonly cyclicbatchreporthpc_count: (a: number) => number;
    readonly cyclicbatchreporthpc_get_ball: (a: number, b: number) => number;
    readonly cyclicbatchreporthpc_get_hazard_rate: (a: number, b: number) => number;
    readonly cyclicbatchreporthpc_get_phase_angle: (a: number, b: number) => number;
    readonly cyclicbatchreporthpc_get_phase_resonance: (a: number, b: number) => number;
    readonly cyclicbatchreporthpc_get_quality_factor: (a: number, b: number) => number;
    readonly cyclicbatchreporthpc_get_score: (a: number, b: number) => number;
    readonly dot_product_f64: (a: number, b: number, c: number, d: number) => number;
    readonly engine_version: (a: number) => void;
    readonly epigenomematrixwasmresult_epistatic_matrix_flat: (a: number, b: number) => void;
    readonly epigenomematrixwasmresult_epistatic_synergy: (a: number, b: number) => void;
    readonly epigenomematrixwasmresult_evidence_samples_flat: (a: number, b: number) => void;
    readonly epigenomematrixwasmresult_gene_stability: (a: number, b: number) => void;
    readonly epigenomematrixwasmresult_post_mortem_signal: (a: number, b: number) => void;
    readonly epigenomematrixwasmresult_raw_target_weights: (a: number, b: number) => void;
    readonly epigenomewalkforwardwasmresult_base_inc_probs: (a: number, b: number) => void;
    readonly epigenomewalkforwardwasmresult_epi_inc_probs: (a: number, b: number) => void;
    readonly epigenomewalkforwardwasmresult_top5_base: (a: number, b: number) => void;
    readonly epigenomewalkforwardwasmresult_top5_epi: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_ball_active_channels: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_ball_channel_z_flat: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_ball_current_gaps: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_ball_stouffer_p: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_ball_stouffer_z: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_bin_z_scores: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_blended_probs: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_drought_draws: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_drought_pressure: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_drought_z_scores: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_model_weights: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_optimal_five: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_pool_baseline_probs: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_reserve_two: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_top_predicted_bins: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_tranche_quotas: (a: number, b: number) => void;
    readonly gaprangeanalysiswasmresult_transition_matrix_order1: (a: number, b: number) => void;
    readonly gaprangewalkforwardwasmresult_step_actual_counts: (a: number, b: number) => void;
    readonly gaprangewalkforwardwasmresult_step_brier_scores: (a: number, b: number) => void;
    readonly gaprangewalkforwardwasmresult_step_draw_indices: (a: number, b: number) => void;
    readonly gaprangewalkforwardwasmresult_step_optimal_five_hits: (a: number, b: number) => void;
    readonly gaprangewalkforwardwasmresult_step_predicted_top3: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_attribution_score: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_cohens_d: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_ensemble_90: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_ensemble_ranks_90: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_gene_means_90: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_gene_stds_90: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_mean_non_winners: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_mean_winner_rank: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_mean_winners: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_roc_auc: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_sorted_winners: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_std_non_winners: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_std_winners: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_top18_winner_hits: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_verdict_codes: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_winner_dominance_count: (a: number, b: number) => void;
    readonly geneautopsy90wasmresult_winner_z_scores_flat: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_auc_trend_delta: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_brier_skill_lift: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_draw_ensemble_brier: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_draw_ensemble_log_loss: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_draw_ensemble_roc_auc: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_draw_ensemble_top18_hits: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_mean_active_weight: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_mean_attribution_score: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_mean_cohens_d: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_mean_roc_auc: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_mean_winner_rank: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_signal_counts_flat: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_std_roc_auc: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_top18_hit_rate: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_verdict_codes: (a: number, b: number) => void;
    readonly genewalkforwardwasmresult_winner_dominance_rate: (a: number, b: number) => void;
    readonly hawkesoutputhpc_intensities: (a: number, b: number) => void;
    readonly hybridregimeoptimizationhpc_optimized_weights: (a: number, b: number) => void;
    readonly init_engine: () => void;
    readonly inmemorydrawstore_analyze_draw: (a: number, b: number, c: number, d: number) => void;
    readonly inmemorydrawstore_append_single_draw: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number) => void;
    readonly inmemorydrawstore_auto_calibrate_platinum_json: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly inmemorydrawstore_bootstrap_json: (a: number, b: number, c: number, d: number) => void;
    readonly inmemorydrawstore_clear_and_reload: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly inmemorydrawstore_clear_draw: (a: number, b: number, c: number) => void;
    readonly inmemorydrawstore_compute_bivariate_dyads_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly inmemorydrawstore_compute_interdraw_coupling: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly inmemorydrawstore_compute_network_domino_wasm: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly inmemorydrawstore_compute_walk_forward_calibration: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly inmemorydrawstore_evaluate_epigenome_walk_forward_json: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly inmemorydrawstore_evaluate_platinum_walk_forward_json: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly inmemorydrawstore_generate_portfolio: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly inmemorydrawstore_get_current_gaps: (a: number, b: number, c: number, d: number) => void;
    readonly inmemorydrawstore_get_draw_count: (a: number, b: number, c: number) => number;
    readonly inmemorydrawstore_get_frequencies: (a: number, b: number, c: number, d: number) => void;
    readonly inmemorydrawstore_get_network_id: (a: number, b: number, c: number, d: number) => void;
    readonly inmemorydrawstore_new: () => number;
    readonly inmemorydrawstore_rebuild_all_seen_indexes: (a: number) => void;
    readonly mine_cycle_patterns_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly montecarloreporthpc_count: (a: number) => number;
    readonly montecarloreporthpc_get_ball: (a: number, b: number) => number;
    readonly montecarloreporthpc_get_mean: (a: number, b: number) => number;
    readonly montecarloreporthpc_get_p5: (a: number, b: number) => number;
    readonly montecarloreporthpc_get_p95: (a: number, b: number) => number;
    readonly montecarloreporthpc_get_stability_index: (a: number, b: number) => number;
    readonly montecarloreporthpc_get_std_dev: (a: number, b: number) => number;
    readonly native25genepredictionresult_applied_weights: (a: number, b: number) => void;
    readonly native25genepredictionresult_gene_matrix_flat: (a: number, b: number) => void;
    readonly native25genepredictionresult_scores: (a: number, b: number) => void;
    readonly native25genepredictionresult_top_10: (a: number, b: number) => void;
    readonly native25genepredictionresult_top_5: (a: number, b: number) => void;
    readonly nativepredictionresult_scores: (a: number, b: number) => void;
    readonly nativepredictionresult_top_10: (a: number, b: number) => void;
    readonly nativepredictionresult_top_5: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_best_weights: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_epoch_entropies: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_epoch_grad_norms: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_epoch_train_losses: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_epoch_val_losses: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_last_gradients: (a: number, b: number) => void;
    readonly neuralbceoptimizationhpc_last_momentum: (a: number, b: number) => void;
    readonly optimize_neural_weights_bce_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number, p: number, q: number, r: number, s: number, t: number, u: number) => number;
    readonly patternminingwasmresult_active_cycle_numbers: (a: number, b: number) => void;
    readonly patternminingwasmresult_ball_cycle_counts: (a: number, b: number) => void;
    readonly patternminingwasmresult_pair_cycle_indices_flat: (a: number, b: number) => void;
    readonly patternminingwasmresult_pair_cycle_offsets: (a: number, b: number) => void;
    readonly patternminingwasmresult_pair_cycle_supports: (a: number, b: number) => void;
    readonly patternminingwasmresult_pair_tuples: (a: number, b: number) => void;
    readonly patternminingwasmresult_same_draw_pair_counts: (a: number, b: number) => void;
    readonly patternminingwasmresult_source_ball_counts: (a: number, b: number) => void;
    readonly patternminingwasmresult_transition_cycle_indices_flat: (a: number, b: number) => void;
    readonly patternminingwasmresult_transition_cycle_offsets: (a: number, b: number) => void;
    readonly patternminingwasmresult_transition_tuples: (a: number, b: number) => void;
    readonly patternminingwasmresult_triplet_cycle_indices_flat: (a: number, b: number) => void;
    readonly patternminingwasmresult_triplet_cycle_offsets: (a: number, b: number) => void;
    readonly patternminingwasmresult_triplet_tuples: (a: number, b: number) => void;
    readonly prioranalysisreport_regime_label: (a: number, b: number) => void;
    readonly project_markov_next_state: (a: number, b: number, c: number, d: number, e: number, f: number) => void;
    readonly run_aco_optimization_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: bigint) => number;
    readonly run_monte_carlo_whatif_hpc: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: bigint) => number;
    readonly run_native_25_gene_prediction_pipeline: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => number;
    readonly run_native_prediction_pipeline: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly run_simulation_hpc: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly score_epigenome_walk_forward_step_calibrated_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => number;
    readonly score_epigenome_walk_forward_step_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly simulationresulthpc_balances: (a: number, b: number) => void;
    readonly simulationresulthpc_drawdowns: (a: number, b: number) => void;
    readonly solve_combinatorial_annealing_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: bigint) => number;
    readonly spatialfieldmetricshpc_gravity_pulls: (a: number, b: number) => void;
    readonly spatialfieldmetricshpc_grid_density: (a: number, b: number) => void;
    readonly spectralanalysisresult_dominant_frequency: (a: number) => number;
    readonly spectralanalysisresult_dominant_period: (a: number) => number;
    readonly spectralanalysisresult_energy: (a: number) => number;
    readonly spectralanalysisresult_psd: (a: number, b: number) => void;
    readonly stack_channel_weights_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly tensor_score_wasm: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly topologicallyapunovresult_divergence_force: (a: number) => number;
    readonly topologicallyapunovresult_is_chaotic: (a: number) => number;
    readonly topologicallyapunovresult_lyapunov_exponent: (a: number) => number;
    readonly topologicallyapunovresult_topological_entropy: (a: number) => number;
    readonly walkforwardreport_calibration_quality_label: (a: number, b: number) => void;
    readonly wasmbivariatereport_dyads_count: (a: number) => number;
    readonly wasmbivariatereport_get_dyad: (a: number, b: number) => number;
    readonly wasmbivariatereport_transition_matrix_flat: (a: number, b: number) => void;
    readonly wasmchainreactionresult_avalanche_critical_numbers: (a: number, b: number) => void;
    readonly wasmchainreactionresult_resonance_spectrum: (a: number, b: number) => void;
    readonly wasmdominoresult_domino_energies: (a: number, b: number) => void;
    readonly wasmdominoresult_empty: (a: number) => number;
    readonly wasmdominoresult_kinetic_dissipation_rate: (a: number) => number;
    readonly wasmdominoresult_lead_trigger_numbers: (a: number, b: number) => void;
    readonly wasmheatkernelresult_diffusion_matrix: (a: number, b: number) => void;
    readonly wasmheatkernelresult_harmonic_centralities: (a: number, b: number) => void;
    readonly wasmheatkernelresult_trace_energy: (a: number) => number;
    readonly wasmpredictionportfolio_prediction_mode: (a: number, b: number) => void;
    readonly wasmpredictionportfolio_scores_flat: (a: number, b: number) => void;
    readonly wasmpredictionportfolio_strategies: (a: number, b: number) => void;
    readonly wasmpredictionportfolio_tickets_flat: (a: number, b: number) => void;
    readonly __wbindgen_export: (a: number, b: number, c: number) => void;
    readonly __wbindgen_export2: (a: number, b: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
