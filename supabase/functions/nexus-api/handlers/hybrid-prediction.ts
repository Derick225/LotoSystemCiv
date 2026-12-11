import { createClient } from 'supabase';
import { GoogleGenAI, Type } from 'genai';
import { corsHeaders } from '../../_shared/cors.ts';
import {
  CANONICAL_GENE_KEYS,
  canonicalizeGeneWeights,
  isDrawWithoutMachineCanonical,
} from '../../_shared/forensic-learning-engine.ts';

export async function handleHybridPrediction(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Configuration Supabase manquante.');
    }

    const authHeader = req.headers.get('Authorization');
    const token = (authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (token !== supabaseKey) {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const {
        data: { user },
        error: authErr,
      } = await supabase.auth.getUser(token);
      if (authErr || !user) {
        return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    const body = reqBody || (await req.json().catch(() => ({})));
    const { drawName, history, regime, hurst, entropy } = body;

    if (!drawName || !history || !Array.isArray(history)) {
      return new Response(JSON.stringify({ error: "Paramètres 'drawName' et 'history' requis." }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const apiKey = Deno.env.get('GEMINI_API_KEY');
    if (!apiKey) {
      return new Response(
        JSON.stringify({
          error: 'GEMINI_NOT_CONFIGURED',
          message: "La clé API Gemini n'est pas configurée dans les secrets.",
        }),
        {
          status: 412,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      );
    }

    const ai = new GoogleGenAI({ apiKey });
    const withoutMachine = isDrawWithoutMachineCanonical(drawName);

    const prompt = `En tant qu'expert en stochastique appliquée, théorie de la mesure et cybernétique pour les loteries 5/90 (notamment ${drawName}), votre rôle est de configurer optimalement les poids de notre ensemble d'algorithmes mathématiques de prédiction.

Données du tirage actuel (CALCULÉES EMPIRIQUEMENT PAR LE CŒUR STATISTIQUE LOCAL) :
- Jeu : ${drawName}
- Régime thermodynamique global détecté : ${regime || 'Indéterminé'}
- Exposant de Hurst : ${hurst !== undefined ? hurst : '0.5'}
- Entropie de Shannon : ${entropy !== undefined ? entropy : 'Inconnue'}
- Tirage sans numéros machine : ${withoutMachine ? 'OUI (forcer machine_transfer à 0)' : 'NON'}

Historique récent (les 15 derniers tirages réels) :
${JSON.stringify(
  history.slice(0, 15).map((h: any) => ({ date: h.date, gagnants: h.gagnants })),
  null,
  2
)}

Liste EXHAUSTIVE des 25 canaux ACTIFS de l'ensemble pour lesquels vous devez attribuer des poids relatifs continus (de 0.0 à 10.0). Cette liste est la source de vérité du moteur : vous devez fournir un poids pour CHACUN, sans en omettre ni en inventer :
1. frequency (analyse classique de fréquence de sortie)
2. gap (analyse d'écarts de sortie)
3. spectral (transformation de Fourier spectrale DFT)
4. markov (chaînes de transition markoviennes de premier ordre)
5. bayes (loi bayésienne de probabilités a posteriori)
6. momentum (vitesse locale de sortie)
7. affinity (indices d'affinités de co-occurrence de paires)
8. spatial (topologie et géométrie des numéros sur la grille 9x10)
9. temporal (processus de Hawkes spatio-temporel)
10. fractal (analyse multi-fractale des séries de tirages)
11. shadow (lissage topologique gaussien du spillover des derniers gagnants)
12. network (lift moyen continu de co-occurrence sur le graphe d'affinités réelles)
13. echo_state (réseau à état d'écho de réservoir)
14. gap_sequence (champ moyen d'Ising & potentiel topologique d'aimantation de réseau)
15. derived_neighbor (corrélation par voisinage dérivé)
16. gap_pattern (processus de Hawkes discret multivarié sur les écarts)
17. sequence_pattern (entropie de permutation locale & compressibilité informationnelle)
18. gap_cadence (rythme et cadence harmonique des écarts)
19. gap_trend (tendance de dérive locale, lissage de Holt niveau + tendance)
20. inter_monthly_resonance (transformée en ondelettes continues Ricker sur la période physique T0=18)
21. isolation_anomaly (fusion à variance inverse des scores d'anomalie et d'écart)
22. gap_band_sequence (chaînes de Markov sur les tranches d'écarts)
23. machine_transfer (carry-over cinématique du plateau Machine vers les Gagnants ; forcé à 0 sur les tirages sans machine)
24. inter_draw_resonance (flux inter-tirages à réseaux étanches hebdomadaire/quotidien)
25. jaccard (similitude de Jaccard ensembliste des tirages précédents)

DIRECTIVES DE QUANTIFICATION ET DE NARRATION (NON NÉGOCIABLES) :
1. RIGUEUR DES MÉTRIQUES : Le champ 'rationale' et 'strategicAdvice' doivent s'appuyer UNIQUEMENT et EXCLUSIVEMENT sur les indicateurs chiffrés locaux fournis ci-dessus (Exposant de Hurst, Entropie de Shannon). Il vous est STRICTEMENT INTERDIT d'inventer, d'estimer ou d'halluciner d'autres métriques spéculatives non calculées par notre moteur.
2. CONTINUITÉ ET CYBERNÉTIQUE : Ajustez les poids de façon différentiable et continue. Si H < 0.5, favorisez markov/bayes/shadow/fractal. Si H > 0.5, favorisez gap_trend/gap_cadence/frequency/momentum.
3. EXPLICATION SCIENTIFIQUE : Ton académique, rigoureux et précis.

Générez la meilleure configuration de poids dans le schéma JSON spécifié.`;

    const weightProperties = Object.fromEntries(
      CANONICAL_GENE_KEYS.map((key) => [key, { type: Type.NUMBER }])
    );

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            weights: {
              type: Type.OBJECT,
              properties: weightProperties,
              required: [...CANONICAL_GENE_KEYS],
            },
            rationale: { type: Type.STRING },
            confidence: { type: Type.NUMBER },
            strategicAdvice: { type: Type.STRING },
          },
          required: ['weights', 'rationale', 'confidence', 'strategicAdvice'],
        },
      },
    });

    const responseText = response.text;
    if (!responseText) {
      throw new Error('Réponse vide de Gemini');
    }

    const parsedData = JSON.parse(responseText.trim());
    parsedData.weights = canonicalizeGeneWeights(parsedData.weights, { drawName, history });

    return new Response(JSON.stringify(parsedData), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error: any) {
    console.error('Erreur dans hybrid-prediction:', error);
    return new Response(JSON.stringify({ error: error.message || 'Internal Error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}
