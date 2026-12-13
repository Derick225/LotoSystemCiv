# Méthodologie de scoring et limites d'interprétation

Ce document décrit les calculs effectivement présents dans le moteur de prédiction et dans son évaluation. Les noms de méthodes indiquent des familles d'outils ou des heuristiques; ils ne démontrent pas, à eux seuls, qu'un tirage est prévisible ni qu'un mécanisme physique crée un biais. Pour un tirage équitable, chaque combinaison valide conserve la probabilité prescrite par les règles du jeu. Les scores de l'application sont des estimations expérimentales fondées sur l'historique, et ne garantissent ni résultat ni gain.

## 1. Données et représentation

Le pipeline natif traite des tirages de cinq numéros parmi 90. Il calcule, pour chaque numéro, un vecteur de 25 caractéristiques, par exemple la fréquence lissée, l'écart depuis la dernière apparition, des statistiques de cooccurrence et de transition, des mesures spectrales, des motifs d'écarts et, lorsqu'elle est disponible, une caractéristique liée aux numéros machine. Les caractéristiques sans variation dans l'historique sont désactivées; la caractéristique machine est neutralisée lorsqu'aucun signal machine exploitable n'est présent.

Ces caractéristiques sont des transformations descriptives de l'historique. Plusieurs peuvent être corrélées ou représenter des idées voisines. Leur présence ne signifie pas qu'elles contiennent chacune une information prédictive indépendante.

## 2. Construction des scores

Les caractéristiques actives sont normalisées par colonne, puis combinées à l'aide des poids fournis au moteur. Le résultat est transformé en scores marginaux et calibré pour que leur somme soit égale à cinq, conformément au nombre de numéros tirés. Cette contrainte est une cohérence arithmétique : elle ne prouve pas que chaque score individuel est une probabilité exacte, et ne définit pas la probabilité d'une combinaison complète de cinq numéros.

Le classement `top-5` correspond aux cinq scores marginaux les plus élevés. Il ne tient pas compte, à lui seul, de toutes les dépendances possibles entre numéros ni ne signifie que ces cinq numéros forment le meilleur ticket selon une probabilité jointe validée.

## 3. Familles de caractéristiques

- **Fréquence et lissage :** les comptes observés sont stabilisés par des constantes de lissage. Ils décrivent les fréquences historiques; une différence passée peut être du bruit d'échantillonnage.
- **Écarts et cadence :** le temps depuis la dernière apparition et les intervalles historiques entre apparitions sont transformés en scores continus. Un numéro qui n'est pas sorti depuis longtemps n'est pas, de ce seul fait, « dû » à sortir.
- **Transitions et cooccurrences :** les associations entre numéros d'un même tirage ou de tirages successifs sont estimées à partir de l'historique et lissées. Elles décrivent des associations empiriques, pas une causalité ni un mécanisme physique établi.
- **Spectre, ondelettes et mémoire :** les transformations fréquentielles, multi-échelles et l'exposant de Hurst explorent des structures temporelles possibles. Avec des séries finies et de nombreux paramètres explorés, des motifs apparents peuvent survenir par hasard; ils doivent être confirmés hors échantillon.
- **Géométrie, voisinage et symétries :** ces scores codent des relations définies par l'application (par exemple la proximité sur une grille ou des transformations arithmétiques). Leur choix est une hypothèse de modélisation, pas une propriété connue du mécanisme de tirage.
- **Signal machine :** cette caractéristique est conditionnelle à la disponibilité des données correspondantes. Elle ne doit être interprétée que sur un historique correctement aligné et une période où cette donnée est effectivement collectée.

## 4. Calibration et validation historique

Le module de calibration distinct évalue un modèle causal en walk-forward : à chaque étape, il construit les scores avec les tirages antérieurs, puis les compare au tirage suivant. Une partie finale est réservée au holdout et les paramètres de calibration de Platt sont estimés sur les données de tuning. Le rapport inclut notamment le Brier score, le Brier Skill Score (BSS) face à une référence uniforme 5/90, le log-loss, l'ECE, le nombre moyen de résultats dans le top-5 et une estimation de stabilité par blocs.

Ces indicateurs répondent à des questions différentes. Un BSS positif indique une amélioration mesurée sur l'échantillon évalué par rapport à la référence retenue; il ne prouve pas que l'avantage persistera. Le lift top-5 est une mesure de classement historique, pas une garantie de performance future. L'ECE dépend du découpage en groupes et de la taille de l'échantillon. Le holdout et le bootstrap réduisent certains risques d'optimisme, mais leur portée dépend du nombre de tirages, de la séparation temporelle et des choix de protocole.

Les résultats doivent être lus avec les tailles d'échantillon et les incertitudes. Il est préférable de répéter les évaluations sur plusieurs périodes et réseaux, de comparer chaque variante à la même baseline uniforme et de ne jamais régler les paramètres en fonction du holdout final.

## 5. Mesures descriptives et indicateur de confiance

L'entropie de Shannon et l'exposant de Hurst résument certains aspects de la distribution des scores et de la série observée. Une entropie élevée ou basse ne suffit pas à déterminer si la prochaine issue est prédictible; elle ne constitue pas un test de biais mécanique.

Le `confidence_score` du pipeline natif est calculé à partir de la saturation liée au nombre de tirages, de la concentration des scores (via l'entropie) et de l'écart de Hurst à 0,5. Cette formule est un indicateur heuristique de concentration/stabilité, et non une probabilité calibrée de gagner ou une mesure d'exactitude prédictive. L'interface devrait le présenter avec cette réserve explicite et ne pas le confondre avec le BSS ou la calibration mesurée en walk-forward.

## 6. Interprétation et améliorations de validation

Les familles de caractéristiques nombreuses augmentent le risque de surapprentissage et de découverte fortuite de motifs. Pour évaluer leur utilité, comparer le modèle complet à des baselines simples et effectuer des ablations : retirer un canal ou une famille à la fois, puis mesurer le changement des métriques sur des fenêtres temporelles qui n'ont pas servi au réglage. Si de nombreuses variantes sont essayées, tenir compte des comparaisons multiples et rapporter les essais, pas seulement le meilleur résultat.

Enfin, contrôler la qualité des données avant l'analyse : doublons, dates et ordre temporel, tirages manquants, cinq numéros distincts dans l'intervalle prévu, réseau associé et couverture des données machine. Une anomalie de données peut ressembler à un signal statistique.

## 7. Portée des affirmations

Les formulations comme « biais mécanique », « cycle », « rupture » ou « numéro favorisé » doivent être comprises comme des hypothèses exploratoires tant qu'elles ne sont pas étayées par un protocole préenregistré, des données indépendantes et une amélioration reproductible face à une baseline appropriée. Aucune méthode présentée ici ne permet d'affirmer qu'un tirage aléatoire est temporairement « bridé » ou qu'une caractéristique historique cause le résultat suivant.
