import { GoogleGenAI } from "genai";
import { corsHeaders } from "../../_shared/cors.ts";
import { requireEdgeSession } from "../../_shared/auth.ts";
import {
  CANONICAL_ALGO_KEYS,
  CANONICAL_ALGO_METADATA,
  normalizeCanonicalWeights,
} from "../../_shared/algo-keys.ts";

export async function handleHybridPrediction(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const auth = await requireEdgeSession(req, corsHeaders, { allowServiceRole: true });
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const body = reqBody || await req.json().catch(() => ({}));
    const { drawName, history, regime, hurst, entropy } = body;

    if (!drawName || !history || !Array.isArray(history)) {
      return new Response(JSON.stringify({ error: "Paramètres 'drawName' et 'history' requis." }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) {
      return new Response(JSON.stringify({
        error: "GEMINI_NOT_CONFIGURED",
        message: "La clé API Gemini n'est pas configurée dans les secrets."
      }), {
        status: 412,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const ai = new GoogleGenAI({ apiKey });

    const channelListPrompt = CANONICAL_ALGO_METADATA.map(
      (meta, idx) => `${idx + 1}. ${meta.key} (${meta.description})`
    ).join('\n');

    const schemaWeightProperties = Object.fromEntries(
      CANONICAL_ALGO_KEYS.map((key) => [key, { type: "NUMBER" }])
    );

    // --- CONSIGNES STRICTES DE NON-INVENTION DES MÉTRIQUES ---
    const prompt = `En tant qu'expert en stochastique appliquée, théorie de la mesure et cybernétique pour les loteries 5/90 (notamment ${drawName}), votre rôle est de configurer optimalement les poids de notre ensemble de ${CANONICAL_ALGO_KEYS.length} algorithmes mathématiques de prédiction.

Données du tirage actuel (CALCULÉES EMPIRIQUEMENT PAR LE CŒUR STATISTIQUE LOCAL) :
- Jeu : ${drawName}
- Régime thermodynamique global détecté : ${regime || "Indéterminé"}
- Exposant de Hurst : ${hurst !== undefined ? hurst : "0.5"}
- Entropie de Shannon : ${entropy !== undefined ? entropy : "Inconnue"}

Historique récent (les 15 derniers tirages réels) :
${JSON.stringify(history.slice(0, 15).map((h: any) => ({ date: h.date, gagnants: h.gagnants })), null, 2)}

Liste EXHAUSTIVE des ${CANONICAL_ALGO_KEYS.length} canaux ACTIFS de l'ensemble pour lesquels vous devez attribuer des poids relatifs continus (de 0.1 à 10.0). Cette liste est la source de vérité du moteur : vous devez fournir un poids pour CHACUN des ${CANONICAL_ALGO_KEYS.length} canaux, sans en omettre ni en inventer :
${channelListPrompt}

DIRECTIVES DE QUANTIFICATION ET DE NARRATION (NON NÉGOCIABLES) :
1. RIGUEUR DES MÉTRIQUES : Le champ 'rationale' et 'strategicAdvice' doivent s'appuyer UNIQUEMENT et EXCLUSIVEMENT sur les indicateurs chiffrés locaux fournis ci-dessus (Exposant de Hurst, Entropie de Shannon). Il vous est STRICTEMENT INTERDIT d'inventer, d'estimer ou d'halluciner d'autres métriques spéculatives non calculées par notre moteur.
2. CONTINUITÉ ET CYBERNÉTIQUE : Ajustez les poids de façon différentiable et continue. Si l'exposant de Hurst est bas (H < 0.5, régime anti-persistant), augmentez les poids des algorithmes de transition et d'équilibre (markov, bayes, shadow, fractal, gap_sequence, gap_pattern) et réduisez la fréquence linéaire. Si Hurst est élevé (H > 0.5, régime persistant), favorisez la tendance et la cadence (gap_trend, gap_cadence, frequency, momentum, inter_monthly_resonance).
3. EXPLICATION SCIENTIFIQUE : Évitez toute métaphore ésotérique, jargon marketing ou discours flou. Utilisez un ton académique, rigoureux et précis centré sur la dynamique des systèmes chaotiques et les transitions de phase stochastiques.

Générez la meilleure configuration des ${CANONICAL_ALGO_KEYS.length} poids dans le schéma JSON spécifié.`;

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            weights: {
              type: "OBJECT",
              properties: schemaWeightProperties,
              required: [...CANONICAL_ALGO_KEYS]
            },
            rationale: { type: "STRING" },
            confidence: { type: "NUMBER" },
            strategicAdvice: { type: "STRING" }
          },
          required: ["weights", "rationale", "confidence", "strategicAdvice"]
        }
      }
    });

    const responseText = response.text;
    if (!responseText) {
      throw new Error("Réponse vide de Gemini");
    }

    const parsedData = JSON.parse(responseText.trim());
    parsedData.weights = normalizeCanonicalWeights(parsedData.weights);

    return new Response(JSON.stringify(parsedData), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (error: any) {
    console.error("Erreur dans hybrid-prediction:", error);
    return new Response(JSON.stringify({ error: error.message || 'Internal Error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
}
