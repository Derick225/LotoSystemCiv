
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
 * Probabilité théorique exacte a priori de report direct (carry-over d'au moins 1 numéro sur 5/90) :
 * P(X >= 1) = 1 - C(85, 5) / C(90, 5) = 1 - (85*84*83*82*81)/(90*89*88*87*86) = 0.25365268... (~25.37%)
 */
/**
 * Récupère l'heure programmée officielle du tirage (ex: '10:00', '13:00', '16:00', '19:55')
 */
export const getDrawScheduledTime = (drawName?: string | null): string => {
  if (!drawName) return '13:00';
  const norm = normalizeDrawName(drawName);
  for (const slots of Object.values(DRAW_SCHEDULE)) {
    for (const [time, name] of Object.entries(slots)) {
      if (normalizeDrawName(name) === norm) {
        return time;
      }
    }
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

