//! # In-Memory Store & Zero-Cost Draw Cache (Rust Core)
//!
//! Stockage mémoire ultra-compact et contigu pour l'historique complet des tirages 5/90.
//! Éradique les requêtes SQL répétitives et les Edge Functions Supabase en conservant
//! l'état en mémoire vive (RAM locale / WASM Linear Memory).
//!
//! Caractéristiques architecturales :
//! - Représentation compacte `CompactDraw` (24 octets par tirage) avec masque binaire `u128`.
//! - Test d'appartenance et intersection de tirages en 1 cycle d'horloge CPU (`count_ones()`).
//! - Dédoublonnage strict par clé composite déterministe O(1).
//! - Tri chronologique strict garanti (flèche du temps respectée pour les écarts).
//! - Normalisation des horodatages POSIX en secondes (u64).
//! - Zéro allocation dynamique lors de l'inférence.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;

pub const TOTAL_NUMBERS: usize = 90;
pub const NUMBERS_PER_DRAW: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    InvalidNumber(u8),
    EmptyHistory,
    InsufficientHistory(usize),
    SerializationError(String),
    DrawNotFound(String),
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EngineError::InvalidNumber(n) => write!(f, "Numéro invalide hors domaine [1..90]: {}", n),
            EngineError::EmptyHistory => write!(f, "Historique vide pour le tirage demandé"),
            EngineError::InsufficientHistory(n) => write!(f, "Historique insuffisant ({}/5 requis) pour inférence", n),
            EngineError::SerializationError(e) => write!(f, "Erreur de sérialisation: {}", e),
            EngineError::DrawNotFound(name) => write!(f, "Tirage non trouvé dans le cache: {}", name),
        }
    }
}

impl std::error::Error for EngineError {}

fn strip_french_accents_upper(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        let mapped = match ch {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'À' | 'Á' | 'Â' | 'Ã' | 'Ä' => 'A',
            'é' | 'è' | 'ê' | 'ë' | 'É' | 'È' | 'Ê' | 'Ë' => 'E',
            'ì' | 'í' | 'î' | 'ï' | 'Ì' | 'Í' | 'Î' | 'Ï' => 'I',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' => 'O',
            'ù' | 'ú' | 'û' | 'ü' | 'Ù' | 'Ú' | 'Û' | 'Ü' => 'U',
            'ç' | 'Ç' => 'C',
            '_' | '-' | '/' => ' ',
            other => other,
        };
        for up in mapped.to_uppercase() {
            out.push(up);
        }
    }
    out
}

pub fn canonicalize_draw_name(raw: &str) -> String {
    let ascii = strip_french_accents_upper(raw.trim());
    let words: Vec<&str> = ascii.split_whitespace().collect();
    if words.is_empty() {
        return String::new();
    }
    let start = if matches!(words[0], "LOTO" | "TIRAGE") { 1 } else { 0 };
    if start >= words.len() {
        return String::new();
    }
    words[start..].join(" ")
}

#[inline]
pub fn is_draw_without_machine(canonical_name: &str) -> bool {
    canonical_name == "FORTUNE THURSDAY"
}

#[inline]
pub fn classify_network_id(canonical_name: &str) -> &'static str {
    match canonical_name {
        "MONDAY SPECIAL"
        | "LUCKY TUESDAY"
        | "MIDWEEK"
        | "FORTUNE THURSDAY"
        | "FRIDAY BONANZA"
        | "NATIONAL" => "hebdomadaire",
        "REVEIL"
        | "ETOILE"
        | "AKWABA"
        | "LA MATINALE"
        | "EMERGENCE"
        | "SIKA"
        | "PREMIERE HEURE"
        | "FORTUNE"
        | "BARAKA"
        | "KADO"
        | "PRIVILEGE"
        | "MONNI"
        | "CASH"
        | "SOLUTION"
        | "WARI"
        | "SOUTRA"
        | "DIAMANT"
        | "MOAYE"
        | "BENEDICTION"
        | "PRESTIGE"
        | "AWALE"
        | "ESPOIR" => "quotidien",
        _ => "isolated",
    }
}

#[inline]
fn draw_slot_offset_seconds(canonical_name: &str) -> u64 {
    match canonical_name {
        "REVEIL" | "LA MATINALE" | "PREMIERE HEURE" | "KADO" | "CASH" | "SOUTRA"
        | "BENEDICTION" => 10 * 3600,
        "ETOILE" | "EMERGENCE" | "FORTUNE" | "PRIVILEGE" | "SOLUTION" | "DIAMANT"
        | "PRESTIGE" => 13 * 3600,
        "AKWABA" | "SIKA" | "BARAKA" | "MONNI" | "WARI" | "MOAYE" | "AWALE" => 16 * 3600,
        "MONDAY SPECIAL"
        | "LUCKY TUESDAY"
        | "MIDWEEK"
        | "FORTUNE THURSDAY"
        | "FRIDAY BONANZA"
        | "NATIONAL"
        | "ESPOIR" => 19 * 3600 + 55 * 60,
        _ => 13 * 3600,
    }
}

/// Algorithme civil grégorien exact (Howard Hinnant) -> secondes Unix UTC (00:00:00)
#[inline]
fn exact_civil_posix_seconds(year: i64, month: i64, day: i64) -> u64 {
    let m_clamped = month.clamp(1, 12);
    let d_clamped = day.clamp(1, 31);
    let y = year - if m_clamped <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (m_clamped + if m_clamped > 2 { -3 } else { 9 }) + 2) / 5 + d_clamped - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    if days <= 0 {
        0
    } else {
        (days as u64) * 86400
    }
}

fn parse_embedded_hm_seconds(date_str: &str) -> Option<u64> {
    let bytes = date_str.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        if b == b'T' || b == b' ' {
            let rest = &date_str[idx + 1..];
            let hm: Vec<&str> = rest.split(':').collect();
            if hm.len() >= 2 {
                if let (Ok(h), Ok(m)) = (
                    hm[0].trim().parse::<u64>(),
                    hm[1].chars().take(2).collect::<String>().parse::<u64>(),
                ) {
                    if h < 24 && m < 60 {
                        return Some(h * 3600 + m * 60);
                    }
                }
            }
        }
    }
    None
}

/// Parseur déterministe de dates ISO ou formats standards en secondes POSIX
pub fn parse_date_to_posix_seconds(date_str: &str) -> u64 {
    parse_date_to_posix_seconds_for_draw(date_str, "")
}

pub fn parse_date_to_posix_seconds_for_draw(date_str: &str, canonical_draw: &str) -> u64 {
    let s = date_str.trim();
    if s.is_empty() {
        return 0;
    }

    let date_only = s.split(|c| c == 'T' || c == ' ').next().unwrap_or(s);
    let time_offset = parse_embedded_hm_seconds(s)
        .unwrap_or_else(|| draw_slot_offset_seconds(canonical_draw));

    if date_only.contains('-') {
        let parts: Vec<&str> = date_only.split('-').collect();
        if parts.len() == 3 {
            if parts[0].len() == 4 {
                if let (Ok(y), Ok(m), Ok(d)) = (
                    parts[0].parse::<i64>(),
                    parts[1].parse::<i64>(),
                    parts[2].parse::<i64>(),
                ) {
                    return exact_civil_posix_seconds(y, m, d) + time_offset;
                }
            } else if let (Ok(d), Ok(m), Ok(y)) = (
                parts[0].parse::<i64>(),
                parts[1].parse::<i64>(),
                parts[2].parse::<i64>(),
            ) {
                return exact_civil_posix_seconds(y, m, d) + time_offset;
            }
        }
    } else if date_only.contains('/') {
        let parts: Vec<&str> = date_only.split('/').collect();
        if parts.len() == 3 {
            if let (Ok(d), Ok(m), Ok(y)) = (
                parts[0].parse::<i64>(),
                parts[1].parse::<i64>(),
                parts[2].parse::<i64>(),
            ) {
                return exact_civil_posix_seconds(y, m, d) + time_offset;
            }
        }
    }

    if let Ok(ts) = s.parse::<u64>() {
        return if ts > 10_000_000_000 { ts / 1000 } else { ts };
    }

    0
}

/// Représentation ultra-compacte alignée en mémoire (24 octets)
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompactDraw {
    /// Horodatage Unix en secondes (POSIX strict)
    pub timestamp: u64,
    /// 5 numéros gagnants triés dans [1..90]
    pub winners: [u8; NUMBERS_PER_DRAW],
    /// 5 numéros machine triés dans [1..90]
    pub machine: [u8; NUMBERS_PER_DRAW],
    /// Masque binaire compact sur 128 bits (bits 1 à 90 activés si présent)
    /// Permet l'intersection stochastique en 1 instruction CPU vectorielle.
    pub winners_mask: u128,
}

impl CompactDraw {
    #[inline]
    pub fn new(
        mut timestamp: u64,
        winners: [u8; NUMBERS_PER_DRAW],
        machine: [u8; NUMBERS_PER_DRAW],
    ) -> Result<Self, EngineError> {
        // Normalisation stricte de l'horodatage en secondes POSIX
        if timestamp > 10_000_000_000 {
            timestamp /= 1000;
        }

        let mut mask: u128 = 0;
        for &w in &winners {
            if w < 1 || (w as usize) > TOTAL_NUMBERS {
                return Err(EngineError::InvalidNumber(w));
            }
            mask |= 1u128 << w;
        }

        Ok(Self {
            timestamp,
            winners,
            machine,
            winners_mask: mask,
        })
    }

    /// Clé composite d'unicité déterministe sur 128 bits
    #[inline(always)]
    pub fn composite_key(&self) -> u128 {
        ((self.timestamp as u128) << 64) ^ self.winners_mask
    }

    /// Nombre de numéros communs entre deux tirages calculé en 1 cycle CPU
    #[inline(always)]
    pub fn intersection_count(&self, other: &CompactDraw) -> u32 {
        (self.winners_mask & other.winners_mask).count_ones()
    }

    /// Vérifie instantanément si un numéro est présent
    #[inline(always)]
    pub fn contains_number(&self, num: u8) -> bool {
        if num < 1 || (num as usize) > TOTAL_NUMBERS {
            return false;
        }
        (self.winners_mask & (1u128 << num)) != 0
    }
}

/// Registre d'état statistique précalculé en O(1) maintenu au fil de l'eau
#[derive(Clone, Debug)]
pub struct IncrementalStats {
    /// Fréquences totales d'apparition [1..=90]
    pub frequencies: [u32; TOTAL_NUMBERS + 1],
    /// Écarts actuels (retards depuis la dernière sortie) [1..=90]
    pub current_gaps: [u32; TOTAL_NUMBERS + 1],
    /// Écarts maximaux historiques observés [1..=90]
    pub max_gaps: [u32; TOTAL_NUMBERS + 1],
    /// Nombre total de tirages analysés
    pub total_draws: usize,
}

impl Default for IncrementalStats {
    fn default() -> Self {
        Self {
            frequencies: [0; TOTAL_NUMBERS + 1],
            current_gaps: [0; TOTAL_NUMBERS + 1],
            max_gaps: [0; TOTAL_NUMBERS + 1],
            total_draws: 0,
        }
    }
}

// Serde ne fournit pas d'implémentation pour les tableaux de plus de 32 éléments :
// sérialisation manuelle sous forme de slices (format JSON inchangé).
impl Serialize for IncrementalStats {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("IncrementalStats", 4)?;
        state.serialize_field("frequencies", &self.frequencies[..])?;
        state.serialize_field("current_gaps", &self.current_gaps[..])?;
        state.serialize_field("max_gaps", &self.max_gaps[..])?;
        state.serialize_field("total_draws", &self.total_draws)?;
        state.end()
    }
}

impl<'de> Deserialize<'de> for IncrementalStats {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::Error as DeError;

        #[derive(Deserialize)]
        struct Repr {
            frequencies: Vec<u32>,
            current_gaps: Vec<u32>,
            max_gaps: Vec<u32>,
            total_draws: usize,
        }

        fn to_array<const N: usize>(values: Vec<u32>, field: &str) -> Result<[u32; N], String> {
            if values.len() != N {
                return Err(format!(
                    "IncrementalStats.{field}: {} valeurs reçues, {N} attendues",
                    values.len()
                ));
            }
            let mut out = [0u32; N];
            out.copy_from_slice(&values);
            Ok(out)
        }

        let repr = Repr::deserialize(deserializer)?;
        Ok(Self {
            frequencies: to_array(repr.frequencies, "frequencies").map_err(DeError::custom)?,
            current_gaps: to_array(repr.current_gaps, "current_gaps").map_err(DeError::custom)?,
            max_gaps: to_array(repr.max_gaps, "max_gaps").map_err(DeError::custom)?,
            total_draws: repr.total_draws,
        })
    }
}

/// Dépôt mémoire contigu pour un type de tirage spécifique (ex: NATIONAL, LUCKY TUESDAY)
#[derive(Clone, Debug, Default, Serialize)]
pub struct DrawTimeline {
    pub draw_name: String,
    pub network_id: String, // "hebdomadaire" ou "quotidien"
    pub history: Vec<CompactDraw>,
    pub stats: IncrementalStats,
    #[serde(skip)]
    pub seen_draws: HashSet<u128>,
}

impl<'de> Deserialize<'de> for DrawTimeline {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Repr {
            draw_name: String,
            network_id: String,
            history: Vec<CompactDraw>,
            stats: IncrementalStats,
        }

        let repr = Repr::deserialize(deserializer)?;
        let mut timeline = Self {
            draw_name: repr.draw_name,
            network_id: repr.network_id,
            history: repr.history,
            stats: repr.stats,
            seen_draws: HashSet::new(),
        };
        timeline.rebuild_seen_index();
        Ok(timeline)
    }
}

impl DrawTimeline {
    pub fn new(draw_name: String, network_id: String) -> Self {
        Self {
            draw_name,
            network_id,
            history: Vec::with_capacity(1024),
            stats: IncrementalStats::default(),
            seen_draws: HashSet::with_capacity(1024),
        }
    }

    /// Ajoute un tirage de façon idempotente (dédoublonnage strict O(1))
    /// Retourne `true` si le tirage a été inséré, `false` s'il existait déjà.
    pub fn append(&mut self, draw: CompactDraw) -> bool {
        let key = draw.composite_key();
        if self.seen_draws.contains(&key) {
            return false; // Tirage déjà présent : no-op garantissant l'invariance des fréquences
        }
        self.seen_draws.insert(key);

        // Mise à jour continue des fréquences et des retards
        for n in 1..=TOTAL_NUMBERS {
            if draw.contains_number(n as u8) {
                self.stats.frequencies[n] += 1;
                if self.stats.current_gaps[n] > self.stats.max_gaps[n] {
                    self.stats.max_gaps[n] = self.stats.current_gaps[n];
                }
                self.stats.current_gaps[n] = 0;
            } else {
                self.stats.current_gaps[n] += 1;
            }
        }
        self.stats.total_draws += 1;
        self.history.push(draw);
        true
    }

    /// Charge en bloc des tirages avec tri chronologique ascendant garanti et dédoublonnage
    pub fn bulk_load_sorted(&mut self, mut draws: Vec<CompactDraw>) -> usize {
        // Tri chronologique strict : du plus ancien vers le plus récent (flèche du temps)
        draws.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));

        let mut loaded = 0usize;
        for draw in draws {
            if self.append(draw) {
                loaded += 1;
            }
        }
        loaded
    }

    /// Réinitialise complètement la timeline (permet une synchronisation propre sans cumul)
    pub fn clear(&mut self) {
        self.history.clear();
        self.seen_draws.clear();
        self.stats = IncrementalStats::default();
    }

    /// Reconstruit l'index de dédoublonnage `seen_draws` à partir de l'historique existant.
    /// Indispensable après désérialisation car `seen_draws` porte `#[serde(skip)]`
    /// et serait vide, cassant silencieusement le dédoublonnage O(1).
    pub fn rebuild_seen_index(&mut self) {
        self.seen_draws.clear();
        self.seen_draws.reserve(self.history.len());
        for draw in &self.history {
            self.seen_draws.insert(draw.composite_key());
        }
    }
}

/// Gestionnaire global du cache in-memory de tous les tirages
#[wasm_bindgen]
pub struct InMemoryDrawStore {
    timelines: HashMap<String, DrawTimeline>,
}

#[wasm_bindgen]
impl InMemoryDrawStore {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            timelines: HashMap::with_capacity(32),
        }
    }

    /// Réinitialise l'historique d'un tirage spécifique
    #[wasm_bindgen]
    pub fn clear_draw(&mut self, draw_name: &str) {
        let norm = canonicalize_draw_name(draw_name);
        if let Some(timeline) = self.timelines.get_mut(&norm) {
            timeline.clear();
        }
    }

    /// Amorce (Bootstrap) le cache depuis un payload JSON compact reçu de Supabase
    /// Trie chronologiquement et dédoublonne strictement chaque tirage.
    #[wasm_bindgen]
    pub fn bootstrap_json(&mut self, json_payload: &str) -> Result<usize, JsValue> {
        #[derive(Deserialize)]
        struct RawDrawInput {
            tirage: Option<String>,
            draw_name: Option<String>,
            date: Option<String>,
            timestamp: Option<u64>,
            gagnants: Vec<u8>,
            machine: Option<Vec<u8>>,
        }

        let raw_draws: Vec<RawDrawInput> = serde_json::from_str(json_payload)
            .map_err(|e| JsValue::from_str(&format!("Erreur parsing JSON: {}", e)))?;

        let mut grouped: HashMap<String, Vec<CompactDraw>> = HashMap::new();

        for raw in raw_draws {
            if raw.gagnants.len() < NUMBERS_PER_DRAW {
                continue;
            }

            let raw_name = raw
                .draw_name
                .or(raw.tirage)
                .unwrap_or_else(|| "GLOBAL".to_string());
            let norm_name = {
                let c = canonicalize_draw_name(&raw_name);
                if c.is_empty() {
                    "GLOBAL".to_string()
                } else {
                    c
                }
            };

            let mut w = [0u8; NUMBERS_PER_DRAW];
            w.copy_from_slice(&raw.gagnants[..NUMBERS_PER_DRAW]);
            w.sort_unstable();

            let mut m = [0u8; NUMBERS_PER_DRAW];
            if !is_draw_without_machine(&norm_name) {
                if let Some(mach) = raw.machine {
                    if mach.len() >= NUMBERS_PER_DRAW {
                        m.copy_from_slice(&mach[..NUMBERS_PER_DRAW]);
                        m.sort_unstable();
                    }
                }
            }

            let ts = if let Some(t) = raw.timestamp {
                if t > 10_000_000_000 { t / 1000 } else { t }
            } else if let Some(d_str) = &raw.date {
                parse_date_to_posix_seconds_for_draw(d_str, &norm_name)
            } else {
                0
            };

            if let Ok(draw) = CompactDraw::new(ts, w, m) {
                grouped.entry(norm_name).or_insert_with(Vec::new).push(draw);
            }
        }

        let mut total_loaded = 0usize;
        for (draw_name, draws) in grouped {
            let network = classify_network_id(&draw_name);

            let entry = self
                .timelines
                .entry(draw_name.clone())
                .or_insert_with(|| DrawTimeline::new(draw_name, network.to_string()));

            total_loaded += entry.bulk_load_sorted(draws);
        }

        Ok(total_loaded)
    }

    /// Récupère la taille de l'historique en RAM pour un tirage donné
    #[wasm_bindgen]
    pub fn get_draw_count(&self, draw_name: &str) -> usize {
        let norm = canonicalize_draw_name(draw_name);
        self.timelines.get(&norm).map(|t| t.history.len()).unwrap_or(0)
    }

    /// Insère un nouveau tirage de façon idempotente (Delta Sync unitaire)
    #[wasm_bindgen]
    pub fn append_single_draw(
        &mut self,
        draw_name: &str,
        mut timestamp: u64,
        winners: &[u8],
        machine: &[u8],
    ) -> Result<bool, JsValue> {
        if winners.len() < NUMBERS_PER_DRAW {
            return Err(JsValue::from_str("Moins de 5 numéros gagnants"));
        }

        if timestamp > 10_000_000_000 {
            timestamp /= 1000;
        }

        let norm = canonicalize_draw_name(draw_name);
        let mut w = [0u8; NUMBERS_PER_DRAW];
        w.copy_from_slice(&winners[..NUMBERS_PER_DRAW]);
        w.sort_unstable();

        let mut m = [0u8; NUMBERS_PER_DRAW];
        if !is_draw_without_machine(&norm) && machine.len() >= NUMBERS_PER_DRAW {
            m.copy_from_slice(&machine[..NUMBERS_PER_DRAW]);
            m.sort_unstable();
        }

        let draw = CompactDraw::new(timestamp, w, m)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;

        let network = classify_network_id(&norm);
        let entry = self
            .timelines
            .entry(norm.clone())
            .or_insert_with(|| DrawTimeline::new(norm, network.to_string()));

        let inserted = entry.append(draw);
        Ok(inserted)
    }

    /// Retourne les fréquences [1..90] directement depuis la RAM locale en O(1)
    #[wasm_bindgen]
    pub fn get_frequencies(&self, draw_name: &str) -> Vec<u32> {
        let norm = canonicalize_draw_name(draw_name);
        if let Some(t) = self.timelines.get(&norm) {
            t.stats.frequencies.to_vec()
        } else {
            vec![0; TOTAL_NUMBERS + 1]
        }
    }

    /// Retourne les écarts actuels [1..90] directement depuis la RAM locale en O(1)
    #[wasm_bindgen]
    pub fn get_current_gaps(&self, draw_name: &str) -> Vec<u32> {
        let norm = canonicalize_draw_name(draw_name);
        if let Some(t) = self.timelines.get(&norm) {
            t.stats.current_gaps.to_vec()
        } else {
            vec![0; TOTAL_NUMBERS + 1]
        }
    }

    /// Analyse préalable complète de l'historique d'un tirage (Entropie, Hurst, FFT, Régime)
    #[wasm_bindgen]
    pub fn analyze_draw(&self, draw_name: &str) -> Result<crate::core_prediction_engine::PriorAnalysisReport, JsValue> {
        let norm = canonicalize_draw_name(draw_name);
        let timeline = self.timelines.get(&norm)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent du cache mémoire", draw_name)))?;
        Ok(crate::core_prediction_engine::analyze_draw_timeline(timeline))
    }

    /// Génère un portefeuille de tickets diversifiés (100% calculé en RAM Wasm locale, zéro réseau)
    #[wasm_bindgen]
    pub fn generate_portfolio(&self, draw_name: &str, num_tickets: usize) -> Result<crate::core_prediction_engine::WasmPredictionPortfolio, JsValue> {
        let norm = canonicalize_draw_name(draw_name);
        let timeline = self.timelines.get(&norm)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent du cache mémoire", draw_name)))?;
        let prior = crate::core_prediction_engine::analyze_draw_timeline(timeline);
        crate::core_prediction_engine::generate_multi_ticket_portfolio(timeline, &prior, num_tickets)
            .map_err(|e| JsValue::from_str(&e))
    }

    /// Retourne l'identifiant du réseau ("hebdomadaire", "quotidien" ou "isolated")
    #[wasm_bindgen]
    pub fn get_network_id(&self, draw_name: &str) -> String {
        let norm = canonicalize_draw_name(draw_name);
        if let Some(t) = self.timelines.get(&norm) {
            t.network_id.clone()
        } else {
            classify_network_id(&norm).to_string()
        }
    }

    /// Calcule le couplage continu d'interconnexion entre deux tirages du store
    /// Zéro coupure binaire, poids continu dans ]0.0, 1.0[ selon AGENTS.md
    #[wasm_bindgen]
    pub fn compute_interdraw_coupling(&self, draw_a: &str, draw_b: &str) -> Result<f64, JsValue> {
        let norm_a = canonicalize_draw_name(draw_a);
        let norm_b = canonicalize_draw_name(draw_b);
        let net_a = classify_network_id(&norm_a);
        let net_b = classify_network_id(&norm_b);
        if net_a == "isolated" || net_b == "isolated" || net_a != net_b {
            return Ok(0.0);
        }
        let ta = self.timelines.get(&norm_a)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent", draw_a)))?;
        let tb = self.timelines.get(&norm_b)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent", draw_b)))?;

        Ok(crate::interdraw_dynamics::continuous_pearson_coupling(
            &ta.stats.frequencies,
            &tb.stats.frequencies,
        ))
    }

    /// Calcule la propagation d'advection domino pour un tirage cible
    /// en exploitant les tirages récents du même réseau
    #[wasm_bindgen]
    pub fn compute_network_domino_wasm(
        &self,
        draw_name: &str,
        damping_gamma: f64,
    ) -> Result<crate::interdraw_dynamics::WasmDominoResult, JsValue> {
        let norm = canonicalize_draw_name(draw_name);
        let timeline = self.timelines.get(&norm)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent du cache", draw_name)))?;

        let count = timeline.history.len().min(30);
        if count == 0 {
            return Ok(crate::interdraw_dynamics::WasmDominoResult::empty(damping_gamma));
        }

        let mut flat = Vec::with_capacity(count * NUMBERS_PER_DRAW);
        for d in timeline.history.iter().rev().take(count) {
            for &w in &d.winners {
                flat.push(w as i32);
            }
        }

        Ok(crate::interdraw_dynamics::compute_domino_advection_wasm(
            &flat,
            count,
            damping_gamma,
        ))
    }

    /// Évalue la calibration empirique out-of-fold et la performance Walk-Forward
    #[wasm_bindgen]
    pub fn compute_walk_forward_calibration(
        &self,
        draw_name: &str,
        window_size: usize,
    ) -> Result<crate::calibration::WalkForwardReport, JsValue> {
        let norm = canonicalize_draw_name(draw_name);
        let timeline = self.timelines.get(&norm)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent du cache", draw_name)))?;

        crate::calibration::evaluate_walk_forward_calibration(timeline, window_size)
            .map_err(|e| JsValue::from_str(&e))
    }

    /// Réinitialise complètement un tirage puis recharge en bloc avec tri chronologique et dédoublonnage.
    /// API explicite clear + bulk_load pour synchronisation robuste sans cumul.
    #[wasm_bindgen]
    pub fn clear_and_reload(&mut self, json_payload: &str, draw_name: &str) -> Result<usize, JsValue> {
        let norm = canonicalize_draw_name(draw_name);
        if let Some(timeline) = self.timelines.get_mut(&norm) {
            timeline.clear();
        }
        self.bootstrap_json(json_payload)
    }

    /// Reconstruit les index de dédoublonnage de toutes les timelines.
    /// À appeler après toute désérialisation pour restaurer l'invariant `seen_draws`.
    #[wasm_bindgen]
    pub fn rebuild_all_seen_indexes(&mut self) {
        for timeline in self.timelines.values_mut() {
            timeline.rebuild_seen_index();
        }
    }

    /// Analyse bivariée des dyades croisées et matrice de transition entre tirage source et cible
    #[wasm_bindgen]
    pub fn compute_bivariate_dyads_wasm(
        &self,
        source_draw: &str,
        target_draw: &str,
        min_z_score: f64,
    ) -> Result<crate::interdraw_matrix::WasmBivariateReport, JsValue> {
        let norm_src = canonicalize_draw_name(source_draw);
        let norm_tgt = canonicalize_draw_name(target_draw);
        let net_src = classify_network_id(&norm_src);
        let net_tgt = classify_network_id(&norm_tgt);
        if net_src == "isolated" || net_tgt == "isolated" || net_src != net_tgt {
            return Err(JsValue::from_str("Zéro pollution inter-réseaux : source et cible doivent appartenir au même réseau officiel"));
        }
        let ts = self.timelines.get(&norm_src)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage source '{}' absent du cache", source_draw)))?;
        let tt = self.timelines.get(&norm_tgt)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage cible '{}' absent du cache", target_draw)))?;

        Ok(crate::interdraw_matrix::compute_bivariate_dyads_and_matrix(
            &ts.history,
            &tt.history,
            min_z_score,
        ))
    }

    /// Résout la timeline d'évaluation : utilise prioritairement le store en mémoire Rust,
    /// ou reconstruit fidèlement l'ordre causal exact depuis `orderedDrawsNewestFirst` si fourni.
    fn resolve_eval_timeline_owned(
        &self,
        draw_name: &str,
        ordered_draws_newest_first: Option<&[RawEvalDrawInput]>,
    ) -> Result<std::borrow::Cow<'_, DrawTimeline>, JsValue> {
        let norm = {
            let c = canonicalize_draw_name(draw_name);
            if c.is_empty() {
                "GLOBAL".to_string()
            } else {
                c
            }
        };

        if let Some(raw_draws) = ordered_draws_newest_first {
            if !raw_draws.is_empty() {
                let network = classify_network_id(&norm).to_string();
                let mut tl = DrawTimeline::new(norm.clone(), network);
                let no_machine = is_draw_without_machine(&norm);
                for (idx, raw) in raw_draws.iter().rev().enumerate() {
                    if raw.gagnants.len() < NUMBERS_PER_DRAW {
                        continue;
                    }
                    let mut w = [0u8; NUMBERS_PER_DRAW];
                    w.copy_from_slice(&raw.gagnants[..NUMBERS_PER_DRAW]);
                    w.sort_unstable();

                    let mut m = [0u8; NUMBERS_PER_DRAW];
                    if !no_machine {
                        if let Some(mach) = &raw.machine {
                            if mach.len() >= NUMBERS_PER_DRAW {
                                m.copy_from_slice(&mach[..NUMBERS_PER_DRAW]);
                                m.sort_unstable();
                            }
                        }
                    }

                    let ts = if let Some(t) = raw.timestamp {
                        if t > 10_000_000_000 { t / 1000 } else { t }
                    } else if let Some(d_str) = &raw.date {
                        let parsed = parse_date_to_posix_seconds_for_draw(d_str, &norm);
                        if parsed > 0 { parsed } else { 1_700_000_000 + (idx as u64) * 86_400 }
                    } else {
                        1_700_000_000 + (idx as u64) * 86_400
                    };

                    if let Ok(draw) = CompactDraw::new(ts, w, m) {
                        tl.history.push(draw);
                    }
                }
                tl.rebuild_seen_index();
                return Ok(std::borrow::Cow::Owned(tl));
            }
        }

        let timeline = self
            .timelines
            .get(&norm)
            .ok_or_else(|| JsValue::from_str(&format!("Tirage '{}' absent du cache mémoire", draw_name)))?;
        Ok(std::borrow::Cow::Borrowed(timeline))
    }

    /// Exécute la boucle Walk-Forward Platinum OOS complète en une seule passe dans la RAM Rust.
    #[wasm_bindgen]
    pub fn evaluate_platinum_walk_forward_json(
        &self,
        draw_name: &str,
        config_json: &str,
    ) -> Result<String, JsValue> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Payload {
            #[serde(flatten)]
            config: crate::calibration::PlatinumBatchWalkForwardConfig,
            #[serde(default)]
            ordered_draws_newest_first: Option<Vec<RawEvalDrawInput>>,
        }

        let payload: Payload = serde_json::from_str(config_json)
            .map_err(|e| JsValue::from_str(&format!("Config Walk-Forward invalide: {}", e)))?;
        let timeline = self.resolve_eval_timeline_owned(
            draw_name,
            payload.ordered_draws_newest_first.as_deref(),
        )?;
        let report = crate::calibration::evaluate_platinum_walk_forward_batch(&timeline, &payload.config)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&report)
            .map_err(|e| JsValue::from_str(&format!("Erreur sérialisation Walk-Forward: {}", e)))
    }

    /// Exécute l'auto-calibration multi-profils OOS complète en une seule passe dans la RAM Rust.
    #[wasm_bindgen]
    pub fn auto_calibrate_platinum_json(
        &self,
        draw_name: &str,
        config_json: &str,
    ) -> Result<String, JsValue> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Payload {
            #[serde(flatten)]
            config: crate::calibration::PlatinumBatchAutoCalibrateConfig,
            #[serde(default)]
            ordered_draws_newest_first: Option<Vec<RawEvalDrawInput>>,
        }

        let payload: Payload = serde_json::from_str(config_json)
            .map_err(|e| JsValue::from_str(&format!("Config Auto-Calibrateur invalide: {}", e)))?;
        let timeline = self.resolve_eval_timeline_owned(
            draw_name,
            payload.ordered_draws_newest_first.as_deref(),
        )?;
        let report = crate::calibration::auto_calibrate_platinum_batch(&timeline, &payload.config)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&report)
            .map_err(|e| JsValue::from_str(&format!("Erreur sérialisation Auto-Calibrateur: {}", e)))
    }

    /// Exécute la boucle EpiGenome-SQ Walk-Forward OOS en lot dans la RAM Rust.
    #[wasm_bindgen]
    pub fn evaluate_epigenome_walk_forward_json(
        &self,
        draw_name: &str,
        config_json: &str,
    ) -> Result<String, JsValue> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Payload {
            #[serde(flatten)]
            config: crate::calibration::EpigenomeBatchConfig,
            #[serde(default)]
            ordered_draws_newest_first: Option<Vec<RawEvalDrawInput>>,
        }

        let payload: Payload = serde_json::from_str(config_json)
            .map_err(|e| JsValue::from_str(&format!("Config EpiGenome invalide: {}", e)))?;
        let timeline = self.resolve_eval_timeline_owned(
            draw_name,
            payload.ordered_draws_newest_first.as_deref(),
        )?;
        let report = crate::calibration::evaluate_epigenome_walk_forward_batch(&timeline, &payload.config)
            .map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&report)
            .map_err(|e| JsValue::from_str(&format!("Erreur sérialisation EpiGenome: {}", e)))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawEvalDrawInput {
    date: Option<String>,
    timestamp: Option<u64>,
    gagnants: Vec<u8>,
    machine: Option<Vec<u8>>,
}
