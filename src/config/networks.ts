
export const DRAW_SCHEDULE: Record<string, Record<string, string>> = {
  'Lundi': { 
    '10:00': 'Reveil', 
    '13:00': 'Etoile', 
    '16:00': 'Akwaba', 
    '19:55': 'Monday Special' 
  },
  'Mardi': { 
    '10:00': 'La Matinale', 
    '13:00': 'Emergence', 
    '16:00': 'Sika', 
    '19:55': 'Lucky Tuesday' 
  },
  'Mercredi': { 
    '10:00': 'Premiere Heure', 
    '13:00': 'Fortune', 
    '16:00': 'Baraka', 
    '19:55': 'Midweek' 
  },
  'Jeudi': { 
    '10:00': 'Kado', 
    '13:00': 'Privilege', 
    '16:00': 'Monni', 
    '19:55': 'Fortune Thursday' 
  },
  'Vendredi': { 
    '10:00': 'Cash', 
    '13:00': 'Solution', 
    '16:00': 'Wari', 
    '19:55': 'Friday Bonanza' 
  },
  'Samedi': { 
    '10:00': 'Soutra', 
    '13:00': 'Diamant', 
    '16:00': 'Moaye', 
    '19:55': 'National' 
  },
  'Dimanche': { 
    '10:00': 'Benediction', 
    '13:00': 'Prestige', 
    '16:00': 'Awale', 
    '19:55': 'Espoir' 
  },
};

/**
 * Liste des tirages officiels ne disposant pas de numéros machine (notamment Fortune Thursday).
 * Règle d'or : Fortune (Mercredi 13:00) dispose de numéros machine,
 * tandis que Fortune Thursday (Jeudi 19:55) n'a AUCUN numéro machine.
 */
export const DRAWS_WITHOUT_MACHINE = ['Fortune Thursday'] as const;

export const isDrawWithoutMachine = (drawName?: string | null): boolean => {
  if (!drawName) return false;
  const normalized = drawName
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^(loto|tirage)\s+/i, "")
    .replace(/[\s\-_/]+/g, " ")
    .trim();
  return DRAWS_WITHOUT_MACHINE.some(d => {
    const normD = d
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
    return normD === normalized;
  });
};

/**
 * Détermine de manière stricte et déterministe si un tirage dispose de numéros machine.
 * Les noms de tirage qui n'ont pas de numéro machines ne doivent pas avoir l'algorithme "Transfert Machine".
 * 
 * Règles :
 * 1. Les tirages de DRAWS_WITHOUT_MACHINE (ex: 'Fortune Thursday') n'ont JAMAIS de machine.
 * 2. Si un historique est fourni pour ce tirage, il doit contenir au moins un enregistrement
 *    avec des numéros machine non vides.
 */
export const drawHasMachineNumbers = (
  drawName?: string | null,
  history?: Array<{ drawName?: string; machine?: number[] | string[] }> | null
): boolean => {
  if (!drawName && (!history || history.length === 0)) return true;
  if (drawName && isDrawWithoutMachine(drawName)) return false;
  if (history && history.length > 0) {
    const normTarget = drawName ? normalizeDrawName(drawName) : '';
    const isolated = normTarget
      ? history.filter(d => !d.drawName || normalizeDrawName(d.drawName) === normTarget)
      : history;
    if (isolated.length > 0) {
      return isolated.some(d => Array.isArray(d.machine) && d.machine.length > 0);
    }
    // Zéro fuite inter-tirages : si aucun enregistrement du tirage cible n'est présent, ne pas lire d'autres tirages
    return drawName ? !isDrawWithoutMachine(drawName) : false;
  }
  return !isDrawWithoutMachine(drawName);
};

/**
 * Mesure la couverture continue [0, 1] des données machine sur l'historique isolé du tirage.
 * Permet d'atténuer continûment MACHINE_TRANSFER lorsque le taux de tirages machine disponibles est partiel
 * (et retourne strictement 0 pour les tirages sans machine comme Fortune Thursday).
 */
export const computeMachineCoverage = (
  drawName?: string | null,
  history?: Array<{ drawName?: string; machine?: number[] | string[] }> | null
): number => {
  if (drawName && isDrawWithoutMachine(drawName)) return 0;
  if (!history || history.length === 0) {
    return drawName && isDrawWithoutMachine(drawName) ? 0 : 1;
  }
  const normTarget = drawName ? normalizeDrawName(drawName) : '';
  const isolated = normTarget
    ? history.filter(d => !d.drawName || normalizeDrawName(d.drawName) === normTarget)
    : history;
  if (isolated.length === 0) {
    return drawHasMachineNumbers(drawName, history) ? 1 : 0;
  }
  const validMachineCount = isolated.filter(
    d => Array.isArray(d.machine) && d.machine.length > 0
  ).length;
  return validMachineCount / isolated.length;
};

// Liste plate pour les itérations rapides et les sélecteurs
export const ALL_DRAWS = Object.entries(DRAW_SCHEDULE).flatMap(([day, times]) => 
    Object.entries(times).map(([time, name]) => ({
        name,
        time,
        day
    }))
);

/**
 * CADRE ARCHITECTURAL DES RELATIONS INTER-TIRAGES (2 RÉSEAUX FERMÉS & ÉTANCHES — AGENTS.md)
 * 1. Réseau Hebdomadaire (6 tirages) : MONDAY SPECIAL, LUCKY TUESDAY, MIDWEEK, FORTUNE THURSDAY, FRIDAY BONANZA, NATIONAL.
 * 2. Réseau Quotidien (22 tirages) : REVEIL, ETOILE, AKWABA, LA MATINALE, EMERGENCE, SIKA, PREMIERE HEURE,
 *    FORTUNE, BARAKA, KADO, PRIVILEGE, MONNI, CASH, SOLUTION, WARI, SOUTRA, DIAMANT, MOAYE, BENEDICTION,
 *    PRESTIGE, AWALE, ESPOIR.
 *
 * Graphe Complet : Au sein de chaque réseau, TOUS les tirages sont interconnectés entre eux
 * avec une matrice d'intensité continue issue de mesures statistiques réelles.
 * ZÉRO POLLUTION INTER-RÉSEAUX.
 */
export type InterDrawNetworkId = 'hebdomadaire' | 'quotidien';
export type InterDrawFamilyId = InterDrawNetworkId | 'FAMILY_10H_16H_SUN19H55' | 'FAMILY_13H' | 'FAMILY_19H55';

export interface InterDrawSequenceItem {
  day: string;
  time: string;
  name: string;
}

export interface InterDrawFamilyConfig {
  id: InterDrawFamilyId;
  name: string;
  shortName: string;
  label: string;
  description: string;
  color: string;
  badgeBg: string;
  badgeBorder: string;
  icon: string;
  slotsSummary: string;
  sequence: InterDrawSequenceItem[];
  drawNames: string[];
}

export const INTER_DRAW_NETWORKS: Record<InterDrawNetworkId, InterDrawFamilyConfig> = {
  hebdomadaire: {
    id: 'hebdomadaire',
    name: 'Réseau Hebdomadaire (6 tirages)',
    shortName: 'Hebdomadaire',
    label: 'Réseau Hebdomadaire (6 tirages)',
    description: 'Relations inter-tirages et graphe complet des 6 tirages hebdomadaires LONACI de 19H55 (du lundi au samedi).',
    color: 'text-indigo-400',
    badgeBg: 'bg-indigo-500/10 dark:bg-indigo-950/40',
    badgeBorder: 'border-indigo-500/30 dark:border-indigo-500/40',
    icon: '🌙',
    slotsSummary: '19:55 Lun-Sam (6 tirages)',
    sequence: [
      { day: 'Lundi', time: '19:55', name: 'Monday Special' },
      { day: 'Mardi', time: '19:55', name: 'Lucky Tuesday' },
      { day: 'Mercredi', time: '19:55', name: 'Midweek' },
      { day: 'Jeudi', time: '19:55', name: 'Fortune Thursday' },
      { day: 'Vendredi', time: '19:55', name: 'Friday Bonanza' },
      { day: 'Samedi', time: '19:55', name: 'National' },
    ],
    drawNames: [
      'Monday Special', 'Lucky Tuesday', 'Midweek', 'Fortune Thursday', 'Friday Bonanza', 'National'
    ]
  },
  quotidien: {
    id: 'quotidien',
    name: 'Réseau Quotidien (22 tirages)',
    shortName: 'Quotidien',
    label: 'Réseau Quotidien (22 tirages)',
    description: 'Relations inter-tirages et graphe complet des 22 tirages quotidiens LONACI (10H, 13H, 16H du lundi au dimanche + Espoir Dimanche 19H55).',
    color: 'text-amber-400',
    badgeBg: 'bg-amber-500/10 dark:bg-amber-950/40',
    badgeBorder: 'border-amber-500/30 dark:border-amber-500/40',
    icon: '☀️',
    slotsSummary: '10:00 (7) + 13:00 (7) + 16:00 (7) + Dim 19:55 (1) — 22 tirages',
    sequence: [
      { day: 'Lundi', time: '10:00', name: 'Reveil' },
      { day: 'Lundi', time: '13:00', name: 'Etoile' },
      { day: 'Lundi', time: '16:00', name: 'Akwaba' },
      { day: 'Mardi', time: '10:00', name: 'La Matinale' },
      { day: 'Mardi', time: '13:00', name: 'Emergence' },
      { day: 'Mardi', time: '16:00', name: 'Sika' },
      { day: 'Mercredi', time: '10:00', name: 'Premiere Heure' },
      { day: 'Mercredi', time: '13:00', name: 'Fortune' },
      { day: 'Mercredi', time: '16:00', name: 'Baraka' },
      { day: 'Jeudi', time: '10:00', name: 'Kado' },
      { day: 'Jeudi', time: '13:00', name: 'Privilege' },
      { day: 'Jeudi', time: '16:00', name: 'Monni' },
      { day: 'Vendredi', time: '10:00', name: 'Cash' },
      { day: 'Vendredi', time: '13:00', name: 'Solution' },
      { day: 'Vendredi', time: '16:00', name: 'Wari' },
      { day: 'Samedi', time: '10:00', name: 'Soutra' },
      { day: 'Samedi', time: '13:00', name: 'Diamant' },
      { day: 'Samedi', time: '16:00', name: 'Moaye' },
      { day: 'Dimanche', time: '10:00', name: 'Benediction' },
      { day: 'Dimanche', time: '13:00', name: 'Prestige' },
      { day: 'Dimanche', time: '16:00', name: 'Awale' },
      { day: 'Dimanche', time: '19:55', name: 'Espoir' },
    ],
    drawNames: [
      'Reveil', 'Etoile', 'Akwaba',
      'La Matinale', 'Emergence', 'Sika',
      'Premiere Heure', 'Fortune', 'Baraka',
      'Kado', 'Privilege', 'Monni',
      'Cash', 'Solution', 'Wari',
      'Soutra', 'Diamant', 'Moaye',
      'Benediction', 'Prestige', 'Awale',
      'Espoir'
    ]
  }
};

export const INTER_DRAW_FAMILIES: Record<string, InterDrawFamilyConfig> = {
  hebdomadaire: INTER_DRAW_NETWORKS.hebdomadaire,
  quotidien: INTER_DRAW_NETWORKS.quotidien,
};

/**
 * Probabilité théorique exacte a priori de report direct (carry-over d'au moins 1 numéro sur 5/90) :
 * P(X >= 1) = 1 - C(85, 5) / C(90, 5) = 1 - (85*84*83*82*81)/(90*89*88*87*86) = 0.25365268... (~25.37%)
 */
/**
 * Récupère l'heure programmée officielle du tirage (ex: '10:00', '13:00', '16:00', '19:55')
 */
export const getDrawScheduledTime = (drawName?: string | null): string => {
  if (!drawName) return '13:00';
  const norm = normalizeDrawName(drawName);
  for (const net of Object.values(INTER_DRAW_NETWORKS)) {
    const found = net.sequence.find(s => normalizeDrawName(s.name) === norm);
    if (found) return found.time;
  }
  return '13:00';
};

/**
 * Calcule un timestamp précis (millisecondes) combinant la date ET l'heure du créneau horaire officiel du tirage.
 * Garantit un ordre chronologique strict et déterministe entre tirages du même jour (10H < 13H < 16H < 19H55).
 */
export const getDrawFullTimestamp = (
  dateStr?: string | null,
  drawName?: string | null,
  explicitTime?: string | null
): number => {
  if (!dateStr) return 0;

  // Détection d'heure embarquée dans la chaîne (ex: '2026-09-01T16:00:00' ou '01/09/2026 16:00')
  let embeddedTime: string | null = null;
  const timeMatch = dateStr.match(/[T\s](\d{1,2}):(\d{2})/);
  if (timeMatch) {
    embeddedTime = `${timeMatch[1].padStart(2, '0')}:${timeMatch[2]}`;
  }

  const time = explicitTime || embeddedTime || (drawName ? getDrawScheduledTime(drawName) : '13:00');
  const [hours, minutes] = time.split(':').map(Number);
  const safeHours = Number.isFinite(hours) ? hours : 13;
  const safeMinutes = Number.isFinite(minutes) ? minutes : 0;

  if (dateStr.includes('/')) {
    const datePart = dateStr.split(/[T\s]/)[0];
    const parts = datePart.split('/');
    if (parts.length === 3) {
      const d = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const y = parseInt(parts[2], 10);
      return new Date(y, m, d, safeHours, safeMinutes, 0, 0).getTime();
    }
  } else if (dateStr.includes('-')) {
    const datePart = dateStr.split(/[T\s]/)[0];
    const parts = datePart.split('-');
    if (parts.length === 3) {
      let y = 1970, m = 0, d = 1;
      if (parts[0].length === 4) {
        y = parseInt(parts[0], 10);
        m = parseInt(parts[1], 10) - 1;
        d = parseInt(parts[2], 10);
      } else {
        d = parseInt(parts[0], 10);
        m = parseInt(parts[1], 10) - 1;
        y = parseInt(parts[2], 10);
      }
      return new Date(y, m, d, safeHours, safeMinutes, 0, 0).getTime();
    }
  }

  const parsed = new Date(dateStr);
  if (!isNaN(parsed.getTime())) {
    if (explicitTime || drawName) {
      parsed.setHours(safeHours, safeMinutes, 0, 0);
    }
    return parsed.getTime();
  }
  return 0;
};

// Aliases de compatibilité ascendante non-énumérables
Object.defineProperty(INTER_DRAW_FAMILIES, 'FAMILY_19H55', {
  get: () => INTER_DRAW_NETWORKS.hebdomadaire,
  enumerable: false,
});
Object.defineProperty(INTER_DRAW_FAMILIES, 'FAMILY_10H_16H_SUN19H55', {
  get: () => INTER_DRAW_NETWORKS.quotidien,
  enumerable: false,
});
Object.defineProperty(INTER_DRAW_FAMILIES, 'FAMILY_13H', {
  get: () => INTER_DRAW_NETWORKS.quotidien,
  enumerable: false,
});

/**
 * Normalise un nom de tirage pour matching robuste (accents, casse, préfixes)
 */
export const normalizeDrawName = (drawName?: string | null): string => {
  if (!drawName) return '';
  return drawName
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^(loto|tirage)\s+/i, "")
    .replace(/[\s\-_/]+/g, " ")
    .trim();
};

export const OFFICIAL_DRAW_CANONICAL_MAP: ReadonlyMap<string, string> = new Map(
  ALL_DRAWS.map((d) => [normalizeDrawName(d.name), d.name])
);

/**
 * Résout un nom de tirage brut vers son intitulé canonique officiel (ex: "tirage réveil" -> "Reveil"),
 * ou null si le tirage n'appartient pas au calendrier officiel des 28 tirages.
 */
export const resolveCanonicalOfficialDrawName = (drawName?: string | null): string | null => {
  const norm = normalizeDrawName(drawName);
  if (!norm) return null;
  return OFFICIAL_DRAW_CANONICAL_MAP.get(norm) ?? null;
};

/**
 * Calcul déterministe du miroir décimal d'un numéro 1-90
 */
export const getMirrorNumber = (n: number): number => {
  if (n < 1 || n > 90) return n;
  if (n < 10) {
    const mirror = n * 10;
    return mirror <= 90 ? mirror : n;
  }
  if (n % 10 === 0) {
    return Math.floor(n / 10);
  }
  const str = String(n);
  const reversed = parseInt(str.split('').reverse().join(''), 10);
  return reversed >= 1 && reversed <= 90 ? reversed : n;
};

/**
 * Calcul déterministe du complémentaire à 90 (somme = 91, involution bijective sur [1, 90])
 */
export const getComplement90 = (n: number): number => {
  if (n < 1 || n > 90) return n;
  return 91 - n;
};

/**
 * Retourne la liste des réseaux inter-tirages fermés auxquels appartient un tirage donné.
 * Exemple : 'Espoir' appartient exclusivement au réseau 'quotidien'.
 */
export const getInterDrawFamiliesForDraw = (drawName?: string | null): InterDrawFamilyConfig[] => {
  if (!drawName) return [];
  const norm = normalizeDrawName(drawName);
  return Object.values(INTER_DRAW_NETWORKS).filter(fam =>
    fam.drawNames.some(d => normalizeDrawName(d) === norm)
  );
};

/**
 * Retourne le réseau prioritaire d'un tirage officiel (strictement un seul réseau ou null).
 */
export const getPrimaryInterDrawFamily = (drawName?: string | null): InterDrawFamilyConfig | null => {
  const families = getInterDrawFamiliesForDraw(drawName);
  return families.length > 0 ? families[0] : null;
};

/**
 * Vérifie si un tirage appartient à une famille inter-tirage donnée.
 */
export const isDrawInInterDrawFamily = (drawName: string, familyId: InterDrawFamilyId): boolean => {
  const fam = INTER_DRAW_FAMILIES[familyId];
  if (!fam) return false;
  const norm = normalizeDrawName(drawName);
  return fam.drawNames.some(d => normalizeDrawName(d) === norm);
};

/**
 * Retourne l'identifiant du réseau fermé auquel appartient un tirage ('hebdomadaire' | 'quotidien') ou null si inconnu.
 */
export const getDrawNetworkId = (drawName?: string | null): InterDrawNetworkId | null => {
  if (!drawName) return null;
  const fam = getPrimaryInterDrawFamily(drawName);
  return (fam?.id === 'hebdomadaire' || fam?.id === 'quotidien') ? fam.id : null;
};

/**
 * Résout strictement l'identifiant réseau pour les clés de cache/isolation ('hebdomadaire' | 'quotidien' | 'isolated'),
 * sans jamais rabattre silencieusement un tirage inconnu sur l'un des deux réseaux LONACI.
 */
export const resolveInterDrawNetworkKey = (drawName?: string | null): InterDrawNetworkId | 'isolated' => {
  return getDrawNetworkId(drawName) ?? 'isolated';
};

/**
 * Vérifie si deux tirages appartiennent au même réseau fermé (étanchéité stricte)
 */
export const areDrawsInSameNetwork = (drawA?: string | null, drawB?: string | null): boolean => {
  const netA = getDrawNetworkId(drawA);
  const netB = getDrawNetworkId(drawB);
  return !!netA && !!netB && netA === netB;
};

/**
 * Calcule le prédécesseur et le successeur chronologique direct au sein d'une famille.
 */
export const getFamilyPredecessorAndSuccessor = (
  drawName: string,
  familyId: InterDrawFamilyId
): { predecessor: InterDrawSequenceItem; successor: InterDrawSequenceItem; currentIndex: number } | null => {
  const fam = INTER_DRAW_FAMILIES[familyId];
  if (!fam) return null;
  const norm = normalizeDrawName(drawName);
  const idx = fam.sequence.findIndex(s => normalizeDrawName(s.name) === norm);
  if (idx === -1) return null;

  const len = fam.sequence.length;
  const predIdx = (idx - 1 + len) % len;
  const succIdx = (idx + 1) % len;

  return {
    predecessor: fam.sequence[predIdx],
    successor: fam.sequence[succIdx],
    currentIndex: idx
  };
};

