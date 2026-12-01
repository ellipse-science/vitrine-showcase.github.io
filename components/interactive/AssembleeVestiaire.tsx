"use client";

import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AffiliationSegment, AssembleeRow, DeputyRow } from "@/lib/data/assemblee";
import { slugCirco } from "@/lib/cartes/fonctions";
import type { CarteSite } from "@/lib/cartes/site";
import { CarteDepute, carteComplete, chargerPolices, prechargerPortraits, type ContexteCartes } from "@/components/interactive/CarteDepute";
import { POLICES_VERSO } from "@/lib/cartes/faces";
import { lienAgoraPlus } from "@/lib/data/agoraPlus";
import type { PartyKey } from "@/lib/data/parties";
import { SymboleEnjeu } from "@/components/interactive/SymboleEnjeu";

// Le site est publié sous un basePath sur GitHub Pages (même logique que
// app/layout.tsx, SaillanceTip.tsx, TreemapClient.tsx…) : un chemin
// racine codé en dur ("/images/…") n'est PAS réécrit automatiquement par
// l'export statique de Next, contrairement à un <Image> ou un import. Sans
// ce préfixe, le portrait pointe vers <domaine>/images/… au lieu de
// <domaine>/vitrine-showcase.github.io/images/… et 404 en production tout
// en fonctionnant en local (où le basePath est vide).
const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

// Vestiaire : un banc de casiers, un par parti actif.
//
// Disposition — le banc est FIXE. Les casiers gardent la même largeur et la
// même place quoi qu'il arrive ; ouvrir un casier fait pivoter ses battants et
// déroule un tiroir sous le banc, relié au casier ouvert par une encoche. Le
// premier jet faisait grandir le casier ouvert jusqu'à toute la largeur de la
// grille, ce qui réorganisait la rangée à chaque clic : les autres casiers
// sautaient, et on ne savait plus lequel on venait d'ouvrir.
//
// La carte reprend la grammaire des cartes de collection : macaron de parti en
// guise d'écusson, enjeu dominant en guise de position. Le portrait est un
// duotone redressé (scripts/build_deputy_cards.py).

// Garde-fou d'affichage, VOLONTAIREMENT MINIMAL. Le nettoyage réel vit dans
// le raffineur (aws-refiners, `refiners/agora-decideurs-qc/runtime.R`), qui
// depuis le 2026-07-29 nettoie le corpus AVANT le calcul TF-IDF :
// `strip_speaker_tag()` retire les étiquettes « M. Tanguay : » (la cause du
// mot distinctif « tanguay » chez Marc Tanguay), `build_name_exclusions()`
// écarte les noms d'élus et les sigles de partis, et STOPWORDS_FR /
// STOPWORDS_EN / PROCEDURAL_TERMS couvrent « the », « cède », « considérant ».
//
// Ne PAS réimplémenter ces règles ici. Filtrer la sortie après coup est plus
// faible que nettoyer le corpus en amont (le mot écarté laisse alors la place
// au suivant, au lieu de laisser un trou), et deux listes concurrentes
// divergent. Ce Set ne reste qu'en filet pour un JSON antérieur au correctif :
// un snapshot de `public/data/agora/` plus ancien que le dernier passage du
// raffineur contient encore ces valeurs.
const MOTS_OUTILS = new Set([
  "the", "and", "of", "to", "for", "with", "that", "this",
  "le", "la", "les", "des", "une", "un", "du", "de", "et", "ou",
  "que", "qui", "dans", "pour", "avec", "sur", "par", "aux", "ce", "cette",
]);

function conceptPubliable(mot?: string): string | undefined {
  const m = (mot ?? "").trim();
  if (m.length < 3) return undefined;
  return MOTS_OUTILS.has(m.toLowerCase()) ? undefined : m;
}

// L'intitulé seul ne dit pas d'où vient la distinction. Le calcul retient
// l'expression bien plus fréquente dans CE sous-ensemble (un.e député.e, un
// parti) que dans le reste de l'Assemblée, pas la plus fréquente dans
// l'absolu. Le premier jet disait « ici qu'ailleurs » sans préciser ici-QUOI :
// on nomme donc la base de comparaison. Formulation NEUTRE en genre, la même
// pour les 125 sièges : la carte ne connaît pas le genre de la personne.
// « Concept » et non « mot » : l'extraction produit des expressions d'un OU
// deux mots, et c'est le terme retenu par le raffineur et par la méthodologie.
//
// Ces gloses restent COURTES et VISIBLES en permanence. Une carte finit
// imprimée (tirage impression dans images/deputes/cartes/, cf. assemblee.ts) :
// tout ce qui n'existe qu'au survol disparaît du carton, et ne s'atteint pas
// non plus au doigt sur mobile. Rien d'essentiel ne se cache derrière un
// survol.
function conceptGlose(sujet: "deputy" | "party"): string {
  return sujet === "party"
    ? "Mot bien plus fréquent que chez les autres partis."
    : "Mot bien plus fréquent que chez les autres élu.es.";
}

// Sans concept, le bloc disparaissait sans un mot, et l'absence se lisait comme
// une donnée manquante. Elle est en réalité un résultat : le calcul compare le
// vocabulaire d'une entité à celui des autres, et il arrive que rien ne ressorte
// assez nettement. Le raffineur préfère alors ne rien retenir plutôt qu'une
// banalité (« mieux vaut rien qu'une banalité », agora-decideurs-qc).
//
// Le cas s'observe sur les longues périodes : Maïté Blanchette Vézina ressort
// avec « véhicules zéro » sur la session (4 048 mots) et sans rien sur la
// législature (5 637 mots). Plus de texte, donc plus de vocabulaire de
// procédure, qui finit par noyer les enjeux de fond.
function conceptAbsent(sujet: "deputy" | "party"): string {
  return sujet === "party"
    ? "Aucun mot ne ressort assez nettement de ceux des autres partis sur cette période."
    : "Aucun mot ne ressort assez nettement de ceux des autres élu.es sur cette période.";
}

// Bloc du concept distinctif, partagé par la carte de député et le tiroir de
// parti. Tout est VISIBLE en permanence : pas de survol, pas de repli.
//
// Le premier jet cachait la glose et la citation derrière une pastille ⓘ au
// survol, pour gagner de la place. Deux raisons de revenir en arrière : une
// carte finit imprimée (un survol n'existe pas sur du carton), et un doigt
// sur mobile ne survole rien non plus. La place se gagne donc en écrivant
// plus court, pas en cachant.
//
// La citation fait le gros du travail d'explication : elle montre le mot en
// situation, ce qu'aucune glose ne remplace. Elle passe donc avant la
// mécanique du calcul dans la hiérarchie visuelle.
function ConceptBloc({ concept, glose, absence, citation }: {
  concept?: string;
  glose: string;
  absence: string;
  citation?: string;
}) {
  // L'explication de l'absence est écrite en clair, au même endroit que le
  // concept, et non derrière un survol : voir plus haut, la carte s'imprime et
  // le mobile ne survole pas.
  if (!concept) return <i className="concept-glose concept-vide">{absence}</i>;
  return (
    <>
      <span className="concept-mot">{concept}</span>
      {citation && (
        <span className="concept-citation">«&nbsp;{citation}&nbsp;»</span>
      )}
      {!citation && (
        <span className="concept-citation-indisponible">
          Extrait contenant ce concept non disponible.
        </span>
      )}
      <i className="concept-glose">{glose}</i>
    </>
  );
}

function parcoursResume(segments: AffiliationSegment[]): string {
  const reperes: string[] = [];
  if (segments.length > 1 || segments.some((segment) =>
    segment.startReason === "defection" || segment.endReason === "defection"
  )) reperes.push("Changement d’affiliation");
  if (segments.some((segment) => segment.startReason === "byelection")) {
    reperes.push("Élection partielle");
  }
  if (segments.some((segment) => segment.endReason === "resignation")) {
    reperes.push("Démission");
  }
  return reperes.join(" · ");
}

function raisonDebut(segment: AffiliationSegment, index: number): string | undefined {
  if (segment.startReason === "byelection") return "Entrée à l’Assemblée lors d’une élection partielle";
  if (segment.startReason === "election" && index === 0) return "Entrée à l’Assemblée lors de l’élection générale";
  // Lors d'un changement, la fin du segment précédent porte déjà le repère.
  if (segment.startReason === "defection" && index === 0) return "Changement d’affiliation";
  return undefined;
}

function raisonFin(segment: AffiliationSegment): string | undefined {
  if (segment.endReason === "defection") return "Changement d’affiliation";
  if (segment.endReason === "resignation") return "Fin du mandat par démission";
  if (segment.endReason === "dissolution") return "Fin de la législature";
  return undefined;
}

function ParliamentaryHistory({ segments }: { segments: AffiliationSegment[] }) {
  const resume = parcoursResume(segments);
  return (
    <details className="carte-parcours">
      <summary aria-label={`Afficher le parcours parlementaire\u00a0: ${resume}`}>
        <span className="carte-parcours-repere" aria-hidden="true">
          <svg viewBox="0 0 28 28" focusable="false">
            <circle className="carte-parcours-depart" cx="7" cy="5.8" r="1.7" />
            <path d="M8.8 5.9C14.7 4.7 21.1 6.2 21.2 9.7C21.3 13.2 15.3 13.7 11.2 15C7.6 16.1 7.9 19 12.4 20.2L20.5 22.6" />
            <path d="M17.8 19.8L20.8 22.8L17.2 24.6" />
          </svg>
        </span>
        <span className="carte-parcours-entete">
          <b>Parcours parlementaire</b>
          <i>{resume}</i>
        </span>
        <span className="carte-parcours-chevron" aria-hidden="true" />
      </summary>
      <div className="carte-parcours-contenu">
        <p>
          Les interventions restent associées à l’affiliation détenue au moment où elles ont été prononcées.
        </p>
        <ol className="carte-parcours-frise">
          {segments.map((segment, index) => {
            const debut = raisonDebut(segment, index);
            const fin = raisonFin(segment);
            return (
              <li key={`${segment.label}-${segment.startDate}-${index}`}>
                <span className="carte-parcours-parti">{segment.label}</span>
                <span className="carte-parcours-dates">
                  {segment.endDate
                    ? `Du ${fmtAffiliationDate(segment.startDate)} au ${fmtAffiliationDate(segment.endDate)}`
                    : `Depuis le ${fmtAffiliationDate(segment.startDate)}`}
                </span>
                {debut && <span className="carte-parcours-evenement">{debut}</span>}
                {fin && <span className="carte-parcours-evenement">{fin}</span>}
              </li>
            );
          })}
        </ol>
      </div>
    </details>
  );
}

/** Le renvoi vers la fiche complète de l'élu·e sur Agora+ (lib/data/agoraPlus.ts). */
function LienAgoraPlus({ deputy }: { deputy: DeputyRow }) {
  const href = lienAgoraPlus(deputy.id);
  if (!href) return null;
  return (
    <a className="carte-agora" href={href} target="_blank" rel="noopener">
      Fiche complète sur Agora+<span aria-hidden="true">{"\u00a0"}↗</span>
      <span className="visually-hidden"> (nouvel onglet)</span>
    </a>
  );
}

const MOIS_COURTS = [
  "janv.", "févr.", "mars", "avr.", "mai", "juin",
  "juill.", "août", "sept.", "oct.", "nov.", "déc.",
];

function fmtAffiliationDate(value: string): string {
  const [annee, mois, jour] = value.split("-").map(Number);
  if (!annee || !mois || !jour) return value;
  return `${jour} ${MOIS_COURTS[mois - 1]} ${annee}`;
}

function RichnessDots({ level }: { level: number }) {
  const dots = [];
  for (let i = 1; i <= 5; i++) {
    dots.push(i <= level ? <span key={i}>●</span> : <span key={i} className="empty">○</span>);
  }
  return <>{dots}</>;
}

// Échelle de ton : « favorable » ou « défavorable » tout court ne dit rien à
// personne, et le chiffre d'affichage est inexploitable (amplifié puis borné,
// il colle 81 députés sur 108 à la butée). On place donc un repère sur une
// règle graduée, normalisée sur l'étendue RÉELLEMENT observée dans la période :
// le plus défavorable tient la gauche, le plus favorable la droite, le neutre
// reste au centre. La position se lit par comparaison, ce qui est exactement
// ce que la mesure permet de dire.
function toneScalePct(score: number, maxAbs: number): number {
  if (!(maxAbs > 0)) return 50;
  const ratio = Math.max(-1, Math.min(1, score / maxAbs));
  return Number((50 + ratio * 48).toFixed(1));
}

// Formulation partagée par l'échelle et par les libellés d'accessibilité : le
// nom accessible d'un bouton écrase son contenu, donc la seule façon de rendre
// le ton lisible au lecteur d'écran est de le porter dans l'aria-label parent.
function toneWording(score: number, maxAbs: number): string {
  const sens = score >= 0 ? "favorable" : "défavorable";
  if (!(maxAbs > 0)) return "ton neutre";
  const part = Math.abs(score) / maxAbs;
  if (part < 0.15) return "ton proche du neutre";
  const degre = part > 0.66 ? "nettement" : "plutôt";
  return `ton ${degre} ${sens} par rapport aux autres de la période`;
}

function ToneScale({ score, maxAbs, compact }: {
  score: number;
  maxAbs: number;
  compact?: boolean;
}) {
  const pct = toneScalePct(score, maxAbs);
  return (
    <span
      className={`ton-echelle${compact ? " compacte" : ""}`}
      role="img"
      aria-label={toneWording(score, maxAbs)}
      title={toneWording(score, maxAbs)}
    >
      <span className="ton-piste" aria-hidden="true">
        <span className="ton-neutre" />
        <span className={`ton-repere${score >= 0 ? " est-favorable" : " est-defavorable"}`} style={{ left: `${pct}%` }} />
      </span>
      <span className="ton-bornes" aria-hidden="true">
        <i>défavorable</i>
        <i>favorable</i>
      </span>
    </span>
  );
}

// LA CARTE DU CASIER EST LA CARTE IMPRIMÉE (2 oct. 2026) : même fabrique
// (lib/cartes), même balisage, rendue par CarteDepute dans l'ombre d'un
// élément. La fiche de carte (numéro, rareté, fonction, parcours…) est
// préparée au build et retrouvée ici par la circonscription de l'élu — et son
// parti quand la même personne a deux lignes (une fin de législature
// indépendante garde la carte « Indépendant », comme sur le carton). Sans
// fiche — un élu que la série ne connaîtrait pas — l'ancienne carte du site
// sert de secours : une case vide dirait le contraire de ce qu'on veut dire.
function DeputyCard({ deputy, party, color, maxAbsTone, flipped, onFlip, cartes, contexte }: {
  deputy: DeputyRow;
  party: PartyKey;
  color: string;
  maxAbsTone: number;
  flipped: boolean;
  onFlip: (id: string) => void;
  cartes: CarteSite[];
  contexte: ContexteCartes | null;
}) {
  const partyLabel = party.toUpperCase();
  // La face cachée n'est dessinée qu'à l'approche : survol, focus ou
  // retournement (le verso est la face visible par défaut).
  const [versoPret, setVersoPret] = useState(false);
  const slug = slugCirco(deputy);
  const fiche = cartes.find((c) => c.elu === slug && c.cle === party) ?? cartes.find((c) => c.elu === slug);
  // Mémorisée : un nouvel objet à chaque rendu reconstruisait les faces.
  const carte = useMemo(() => (fiche && contexte ? carteComplete(fiche, deputy, contexte) : null), [fiche, deputy, contexte]);
  if (carte && contexte) {
    return (
      <button
        type="button"
        className={`carte carte--fabrique${flipped ? " est-retournee" : ""}`}
        style={{ ["--pc" as string]: color }}
        onClick={() => { setVersoPret(true); onFlip(deputy.id); }}
        onPointerEnter={() => setVersoPret(true)}
        onFocus={() => setVersoPret(true)}
        aria-pressed={flipped}
        aria-label={
          flipped
            ? `${deputy.name}\u00a0: revenir au recto de la carte`
            : `${deputy.name}, ${partyLabel}, ${deputy.wordsFormatted} mots, `
              + `${toneWording(deputy.toneScore, maxAbsTone)}. Voir les statistiques au verso`
        }
      >
        <span className="carte-pivot">
          <span className="carte-recto"><CarteDepute carte={carte} face="recto" contexte={contexte} actif={!flipped || versoPret} /></span>
          <span className="carte-verso"><CarteDepute carte={carte} face="verso" contexte={contexte} actif={versoPret || flipped} /></span>
        </span>
      </button>
    );
  }
  const concept = conceptPubliable(deputy.signatureWord);
  const enjeux = deputy.enjeuStack.filter((s) => !s.isReste).slice(0, 3);
  // Le verso est un objet fermé au format 5:7. Un concept ou un extrait long
  // peut prendre une ligne de plus lorsque les polices web ne chargent pas et
  // que le navigateur retombe sur Georgia/monospace. On compacte alors les
  // ESPACEMENTS des blocs fixes, jamais le texte, afin de réserver cette ligne
  // sans dépendre des métriques de police propres à une machine.
  const denseBack = (concept?.length ?? 0) > 22
    || (deputy.signatureWordContext?.length ?? 0) > 76;

  return (
    <button
      type="button"
      className={`carte${flipped ? " est-retournee" : ""}${denseBack ? " est-dense" : ""}`}
      style={{ ["--pc" as string]: color }}
      onClick={() => onFlip(deputy.id)}
      aria-pressed={flipped}
      aria-label={
        flipped
          ? `${deputy.name} : revenir au recto de la carte`
          : `${deputy.name}, ${partyLabel}, ${deputy.wordsFormatted} mots, `
            + `${toneWording(deputy.toneScore, maxAbsTone)}. Voir les statistiques au verso`
      }
    >
      <span className="carte-pivot">
        {/* ---------- recto ---------- */}
        <span className="carte-recto">
          <span className="carte-cadre">
            <span className="carte-bandeau">
              <span>Assemblée nationale</span>
              <span aria-hidden="true">◆</span>
            </span>
            <span className="carte-photo">
              {deputy.portrait ? (
                // Le présentoir défile dans un conteneur transformé en 3D.
                // Le lazy-loading natif y laisse certaines cartes hors écran
                // à naturalWidth=0 même après leur arrivée dans la fenêtre.
                // Seul le parti ouvert est monté : charger ses portraits dès
                // l'ouverture reste borné et évite les cadres blancs.
                <img src={`${BASE_PATH}${deputy.portrait}`} alt="" loading="eager" decoding="async" />
              ) : (
                <span className="carte-photo-absente" aria-hidden="true">
                  Portrait non apparié
                </span>
              )}
            </span>
            {deputy.topIssueLabel && (
              <span className="carte-position">
                <SymboleEnjeu cle={deputy.topIssueKey} className="assemblee-symbole" />
                {deputy.topIssueLabel}
              </span>
            )}
            <span className="carte-plaque">
              <span className="carte-nom">{deputy.name}</span>
              {deputy.circonscription && (
                <span className="carte-circo">{deputy.circonscription}</span>
              )}
            </span>
            <span className="carte-macaron">{partyLabel}</span>
          </span>
        </span>

        {/* ---------- verso ---------- */}
        <span className="carte-verso">
          <span className="carte-v-tete">
            <span className="carte-v-nom">{deputy.name}</span>
            <span className="carte-v-macaron">{partyLabel}</span>
          </span>
          {deputy.circonscription && (
            <span className="carte-v-circo">{deputy.circonscription}</span>
          )}

          <span className="carte-v-stats">
            <span>
              <b>{deputy.wordsFormatted}</b>
              <i>mots</i>
            </span>
            <span>
              <b>{deputy.interventions}</b>
              <i>interventions</i>
            </span>
            <span>
              <b className="carte-v-points">
                <RichnessDots level={deputy.richnessLevel} />
              </b>
              <i>diversité lexicale</i>
            </span>
          </span>

          <span className="carte-v-bloc">
            <span className="carte-v-titre">Ton des interventions</span>
            <ToneScale score={deputy.toneScore} maxAbs={maxAbsTone} />
          </span>

          {enjeux.length > 0 && (
            <span className="carte-v-bloc">
              <span className="carte-v-titre">Sujets abordés</span>
              <span className="carte-v-enjeux">
                {enjeux.map((seg) => (
                  <span key={seg.label} className="carte-v-ligne" title={seg.title}>
                    {/* Le libellé est ABRÉGÉ ici (« Gouv. », « Aff. int. ») :
                        le symbole lève l'abréviation, et c'est le même que sur
                        les autres modules. Il vit DANS le libellé, jamais à
                        côté : la rangée est une grille à colonnes fixes, et un
                        enfant de plus décalerait la barre et le pourcentage. */}
                    <i className="carte-v-lbl">
                      <SymboleEnjeu cle={seg.cle} className="assemblee-symbole" />
                      {seg.label}
                    </i>
                    <i className="carte-v-pct">{seg.widthPct}&nbsp;%</i>
                    <i className="carte-v-piste">
                      <i style={{ width: `${seg.widthPct}%`, background: seg.color }} />
                    </i>
                  </span>
                ))}
              </span>
            </span>
          )}

          <span className="carte-v-bloc bloc-concept">
            <span className="carte-v-titre">Concept distinctif</span>
            <ConceptBloc
              concept={concept}
              glose={conceptGlose("deputy")}
              absence={conceptAbsent("deputy")}
              citation={deputy.signatureWordContext}
            />
          </span>

          <span className="carte-v-pied">
            Portrait&nbsp;: Assemblée nationale du Québec
          </span>
        </span>
      </span>
    </button>
  );
}

const DeputyCardMemo = memo(DeputyCard);

// Porte de casier : reste toujours à sa place et à sa taille dans le banc.
/** Partis dont l'écusson est préparé (public/images/cartes/ecusson-<clé>.png). */
const ECUSSONS = new Set<string>(["caq", "plq", "qs", "pq", "pcq"]);

/** La carte d'un élu de la nouvelle Assemblée : le recto seul (bandeau,
 *  portrait, nom, circonscription, parti). Pas de verso, il n'y a encore
 *  rien à y mesurer. */
function CarteEnAttente({ deputy, party, color, cartes, contexte }: {
  deputy: DeputyRow; party: PartyKey; color: string; cartes: CarteSite[]; contexte: ContexteCartes | null;
}) {
  // La carte de la fabrique quand le build l'a préparée (preparerCartesAttente) :
  // le recto seul, qui ne dit rien des débats. Sinon, le recto simple.
  const slug = slugCirco(deputy);
  const fiche = cartes.find((c) => c.elu === slug && c.cle === party) ?? cartes.find((c) => c.elu === slug);
  const carte = useMemo(() => (fiche && contexte ? carteComplete(fiche, deputy, contexte) : null), [fiche, deputy, contexte]);
  if (carte && contexte) {
    return (
      <span className="carte carte--fabrique carte--attente" style={{ ["--pc" as string]: color }}
        role="group" aria-label={`${deputy.name}, ${party.toUpperCase()}${deputy.circonscription ? `, ${deputy.circonscription}` : ""}`}>
        <span className="carte-pivot">
          <span className="carte-recto"><CarteDepute carte={carte} face="recto" contexte={contexte} /></span>
        </span>
      </span>
    );
  }
  return (
    <span className="carte carte--attente" style={{ ["--pc" as string]: color }}
      role="group" aria-label={`${deputy.name}, ${party.toUpperCase()}${deputy.circonscription ? `, ${deputy.circonscription}` : ""}`}>
      <span className="carte-pivot">
        <span className="carte-recto">
          <span className="carte-cadre">
            <span className="carte-bandeau">
              <span>Assemblée nationale</span>
              <span aria-hidden="true">◆</span>
            </span>
            <span className="carte-photo">
              {deputy.portrait ? (
                <img src={`${BASE_PATH}${deputy.portrait}`} alt="" loading="eager" decoding="async" />
              ) : (
                <span className="carte-photo-absente" aria-hidden="true">Portrait à venir</span>
              )}
            </span>
            <span className="carte-plaque">
              <span className="carte-nom">{deputy.name}</span>
              {deputy.circonscription && <span className="carte-circo">{deputy.circonscription}</span>}
            </span>
            <span className="carte-macaron">{party.toUpperCase()}</span>
          </span>
        </span>
      </span>
    </span>
  );
}

/** La nouvelle Assemblée avant sa première séance : sièges et cartes des
 *  élus, aucune mesure de débat (lib/data/assembleeAttente.ts). */
export type VestiaireEnAttente = { electionLibelle: string };

function LockerDoor({ row, open, onToggle, onApproche, maxAbsTone, attente }: {
  row: AssembleeRow;
  open: boolean;
  attente?: VestiaireEnAttente;
  onToggle: () => void;
  /** Survol ou focus : le clic est probable, on précharge ses portraits. */
  onApproche: () => void;
  maxAbsTone: number;
}) {
  const deputies = row.deputies ?? [];
  const nb = deputies.length;
  const sieges = `${nb}\u00a0${nb > 1 ? "sièges" : "siège"}`;
  // deputies arrive déjà trié par mots décroissants (buildDeputyList).
  const plusLoquace = attente ? undefined : deputies[0];
  // CASIER VIDE (Jules, 3 oct.) : les cinq partis gardent leur casier, même
  // sans parole dans la vue ; l'intérieur dit pourquoi il est vide.
  const vide = row.inShadow;
  // Sans article (« du CAQ », « du QS ») : le sigle mène la phrase.
  const raison = attente
    ? `${row.label}\u00a0: aucune personne élue le ${attente.electionLibelle}.`
    : row.aSiege === false
    ? `${row.label}\u00a0: aucune personne élue ne siégeait pendant cette période.`
    : `${row.label}\u00a0: aucune prise de parole pendant cette période.`;
  // Lecteur d'écran (relecture d'Adrien, #924) : le nom du bouton dit l'action,
  // le bilan intérieur passe en description, en phrases. Le dessin de
  // l'intérieur (colonnes, barres) est aria-hidden : lu tel quel, il donnait
  // « Mots Interv. Député·es 139 085 … ».
  const idBilan = useId();
  const enjeuxNommes = (row.enjeuStack ?? []).filter((s) => !s.isReste && s.cle).slice(0, 3);
  const bilan = vide
    ? raison
    : attente
    ? `${row.label}\u00a0: ${sieges}, en attente de la première séance.`
    : [
        `${nb} ${nb > 1 ? "député·es" : "député·e"}, ${row.wordsFormatted ?? "0"} mots, ${(row.interventions ?? 0).toLocaleString("fr-CA")} interventions, ${toneWording(row.toneScore ?? 0, maxAbsTone)}.`,
        enjeuxNommes.length
          ? `Part des interventions\u00a0: ${enjeuxNommes.map((x) => `${(x.title ?? x.label).split(" · ")[0]} ${x.widthPct}\u00a0%`).join(", ")}.`
          : "",
        plusLoquace ? `A le plus parlé\u00a0: ${plusLoquace.name}, ${plusLoquace.wordsFormatted} mots.` : "",
      ].filter(Boolean).join(" ");
  return (
    <button
      type="button"
      className={`casier${open ? " est-ouvert" : ""}${vide ? " est-vide" : ""}`}
      style={{ ["--pc" as string]: row.color }}
      onClick={onToggle}
      onPointerEnter={onApproche}
      onFocus={onApproche}
      aria-expanded={open}
      aria-label={open ? `Casier ${row.label}, ouvert` : `Ouvrir le casier ${row.label}`}
      aria-describedby={idBilan}
    >
      <span id={idBilan} className="visually-hidden">{bilan}</span>
      {/* L'INTÉRIEUR porte tout le bilan (Jules, 3 oct. : « pas trop d'infos
          sur le devant, seulement à l'intérieur »), en panneaux de papier
          comme le verso des cartes : la fiche (mots, interventions,
          député·es, ton), la part des interventions, qui a le plus parlé. */}
      <span className="casier-fond" aria-hidden="true">
        <span className="casier-dedans">
          {attente && !vide && (
            <span className="dedans-bloc">
              <span className="dedans-titre">Sièges</span>
              <span className="dedans-nom">{nb}</span>
              <span className="dedans-sous">En attente de la première séance</span>
            </span>
          )}
          {!attente && <span className="dedans-bloc">
            <span className="dedans-titre">Fiche à l'Assemblée</span>
            <span className="dedans-stats">
              <i>Mots</i><i>Interv.</i><i>Député·es</i>
              <b>{row.wordsFormatted ?? "0"}</b><b>{(row.interventions ?? 0).toLocaleString("fr-CA")}</b><b>{nb}</b>
            </span>
            {!vide && (
              <span className="dedans-ton">
                <i>Ton</i>
                <ToneScale score={row.toneScore ?? 0} maxAbs={maxAbsTone} compact />
              </span>
            )}
          </span>}

          {vide && <span className="dedans-bloc dedans-raison">{raison}</span>}

          {!vide && !attente && row.enjeuStack && row.enjeuStack.length > 0 && (() => {
            const nommes = row.enjeuStack.filter((s) => !s.isReste && s.cle).slice(0, 3);
            const autres = Math.max(0, 100 - nommes.reduce((t, x) => t + x.widthPct, 0));
            const TRAMES = [100, 68, 42];
            return (
              <span className="dedans-bloc">
                <span className="dedans-titre">Part des interventions</span>
                <span className="dedans-empilee">
                  {nommes.map((seg, rang) => (
                    <i
                      key={seg.label}
                      title={seg.title}
                      style={{ width: `${seg.widthPct}%`, background: `color-mix(in srgb, var(--pc) ${TRAMES[rang]}%, var(--carton-papier))` }}
                    >
                      {seg.widthPct >= 9 && (
                        <SymboleEnjeu cle={seg.cle} className="dedans-picto" style={{ color: rang < 2 ? "var(--carton-papier)" : "var(--pc)" }} />
                      )}
                    </i>
                  ))}
                  <i style={{ flex: "1 1 0", background: "color-mix(in srgb, var(--pc) 16%, var(--carton-papier))" }} />
                </span>
                <span className="dedans-legende">
                  {nommes.map((seg) => (
                    <i key={seg.label}>
                      <SymboleEnjeu cle={seg.cle} className="dedans-picto" />
                      {seg.label}&nbsp;<b>{seg.widthPct}&nbsp;%</b>
                    </i>
                  ))}
                  <i className="reste">Autres&nbsp;<b>{autres}&nbsp;%</b></i>
                </span>
              </span>
            );
          })()}

          {plusLoquace && (
            <span className="dedans-bloc">
              <span className="dedans-titre">A le plus parlé</span>
              <span className="dedans-nom">{plusLoquace.name}</span>
              <span className="dedans-sous">{plusLoquace.wordsFormatted} mots</span>
            </span>
          )}
        </span>
      </span>

      {/* LA PORTE, ÉPURÉE : persiennes, porte-étiquette au sigle et à
          l'écusson, poignée et cadenas. Deux faces : l'extérieur peint,
          l'intérieur en tôle nue, qu'on voit quand la porte est ouverte. */}
      <span className="casier-porte">
        <span className="casier-dos" aria-hidden="true"><span className="casier-persiennes"><i /><i /><i /><i /><i /></span><span className="casier-persiennes bas"><i /><i /><i /><i /><i /></span></span>
        <span className="casier-face">
          <span className="casier-charniere haut" aria-hidden="true" />
          <span className="casier-charniere bas" aria-hidden="true" />
          <span className="casier-persiennes" aria-hidden="true"><i /><i /><i /><i /><i /></span>
          <span className="casier-etiquette">
            <span className="casier-sigle">{row.label}</span>
            {ECUSSONS.has(row.key) && (
              <span className="casier-ecusson" aria-hidden="true" style={{ ["--ecusson" as string]: `url(${BASE_PATH}/images/cartes/ecusson-${row.key}.png)` }} />
            )}
          </span>
          <span className="casier-persiennes bas" aria-hidden="true"><i /><i /><i /><i /><i /></span>
          <span className="casier-poignee" aria-hidden="true"><span className="casier-cadenas" /></span>
        </span>
      </span>
    </button>
  );
}

export function AssembleeVestiaire({ rows, shadowRows, cartes = [], contexte = null, attente }: {
  rows: AssembleeRow[];
  shadowRows: AssembleeRow[];
  attente?: VestiaireEnAttente;
  /** Les fiches de carte de la période (lib/cartes/site.ts), préparées au build. */
  cartes?: CarteSite[];
  contexte?: ContexteCartes | null;
}) {
  // Le banc est trié par interventions décroissantes (buildPeriodView) : le
  // premier casier est déjà le parti qui a le plus parlé. On l'ouvre par
  // défaut plutôt que de laisser le tiroir vide au premier coup d'œil.
  const [openParty, setOpenParty] = useState<PartyKey | null>(rows[0]?.key ?? null);
  // Oswald et Archivo Narrow (casiers et verso) : demandées ici, à l'affichage
  // du module, et non dans app/layout.tsx, où elles alourdissaient la feuille
  // de polices de toutes les pages (relecture d'Adrien, #924).
  useEffect(() => { void chargerPolices(POLICES_VERSO); }, []);
  // RECTO PAR DÉFAUT (Jules, 3 oct.) ; le sélecteur retourne toutes les
  // cartes côté verso, celui des données, et un clic sur une carte la
  // retourne seule (`flipped` = l'exception).
  const [face, setFace] = useState<"recto" | "verso">("recto");
  const [flipped, setFlipped] = useState<string | null>(null);

  // Une seule échelle de ton pour tout le module : les positions ne veulent
  // dire quelque chose que si elles se comparent entre elles.
  const maxAbsTone = useMemo(() => {
    let max = 0;
    for (const row of rows) {
      max = Math.max(max, Math.abs(row.toneScore ?? 0));
      for (const dep of row.deputies ?? []) max = Math.max(max, Math.abs(dep.toneScore));
    }
    return max;
  }, [rows]);

  // LE TIROIR SUIT D'UNE IMAGE : la porte doit commencer à s'ouvrir avant que
  // le présentoir se remplisse. `useDeferredValue` laisse passer d'abord le
  // rendu léger (la classe du casier ouvert), puis remplit le tiroir sans
  // bloquer l'animation. Les portes lisent `openParty` directement.
  const partiTiroir = useDeferredValue(openParty);
  const openRow = rows.find((r) => r.key === partiTiroir) ?? null;
  const openIndex = openRow ? rows.findIndex((r) => r.key === openRow.key) : 0;
  const deputies = openRow?.deputies ?? [];


  // Stable d'un rendu à l'autre : sans elle, chaque carte du présentoir se
  // re-rendait (et reconstruisait ses faces) au moindre changement d'état.
  const basculer = useCallback((id: string) => setFlipped((f) => (f === id ? null : id)), []);

  // UN CASIER TOUJOURS OUVERT (Jules, 3 oct.) : la hauteur du module ne doit
  // jamais changer. Cliquer un casier l'ouvre ; cliquer le casier ouvert ne
  // le referme pas (plus de « Refermer », plus d'Échap).
  // CENTRER SUR LES CARTES (Jules, 6 oct.) : un clic sur un casier (ou sur
  // une pastille du filtre, sur téléphone) amène la rangée de cartes au
  // milieu de l'écran, même si le casier était déjà ouvert. Jamais au
  // chargement : seulement après un clic. On attend que le tiroir montre le
  // parti demandé (`partiTiroir` suit `openParty` d'un rendu, voir plus haut),
  // sinon on centrerait l'ancien présentoir.
  const tiroirRef = useRef<HTMLDivElement>(null);
  const aCentrer = useRef(false);
  const [demandeCentrage, setDemandeCentrage] = useState(0);
  useEffect(() => {
    if (!aCentrer.current || partiTiroir !== openParty) return;
    aCentrer.current = false;
    const tiroir = tiroirRef.current;
    const cible = tiroir?.querySelector<HTMLElement>(".tiroir-presentoir, .tiroir-vide") ?? tiroir;
    if (!cible) return;
    const reduit = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    cible.scrollIntoView({ behavior: reduit ? "auto" : "smooth", block: "center" });
  }, [demandeCentrage, partiTiroir, openParty]);

  // Les portraits du casier ouvert partent dès que le module approche de
  // l'écran (1 500 px avant), pas au chargement de la page. Sur téléphone,
  // les 16 premiers seulement : le reste suit à l'approche, comme avant,
  // pour ne pas tirer 6 Mo de données mobiles pour le seul casier CAQ.
  const vestiaireRef = useRef<HTMLDivElement>(null);
  const [proche, setProche] = useState(false);
  useEffect(() => {
    const el = vestiaireRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setProche(true); return; }
    const obs = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setProche(true); obs.disconnect(); } }, { rootMargin: "1500px 0px" });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    if (!proche || !openRow) return;
    const telephone = window.matchMedia("(max-width: 767px)").matches;
    prechargerPortraits(openRow.deputies ?? [], telephone ? 16 : Infinity);
  }, [proche, openRow]);

  const toggle = (key: PartyKey) => {
    aCentrer.current = true;
    setDemandeCentrage((n) => n + 1);
    if (openParty === key) return;
    setOpenParty(key);
    setFlipped(null);
  };

  return (
    <div className="vestiaire" ref={vestiaireRef}>
      {/* SUR TÉLÉPHONE, LES CARTES D'ABORD (Jules, 3 oct.) : pas de banc de
          casiers, un filtre par parti discret, puis le présentoir. Masqué sur
          ordinateur, où les casiers font ce travail. */}
      <nav className="vestiaire-filtre" aria-label="Choisir un parti">
        {rows.map((row) => (
          <button
            key={row.key}
            type="button"
            className={openParty === row.key ? "est-choisi" : undefined}
            style={{ ["--pc" as string]: row.color }}
            aria-pressed={openParty === row.key}
            onClick={() => toggle(row.key)}
          >
            <span className="filtre-point" aria-hidden="true" />
            {row.label}
            <i>{row.deputies?.length ?? 0}</i>
          </button>
        ))}
      </nav>

      <div className="vestiaire-banc">
        {rows.map((row) => (
          <LockerDoor
            key={row.key}
            row={row}
            open={openParty === row.key}
            onToggle={() => toggle(row.key)}
            onApproche={() => prechargerPortraits(row.deputies ?? [], 8)}
            maxAbsTone={maxAbsTone}
            attente={attente}
          />
        ))}
      </div>

      {openRow && (
        <div
          ref={tiroirRef}
          className="vestiaire-tiroir"
          style={{
            ["--pc" as string]: openRow.color,
            ["--i" as string]: openIndex,
            ["--n" as string]: rows.length,
          }}
        >
          <span className="tiroir-encoche" aria-hidden="true" />
          <div className="tiroir-tete">
            <span className="tiroir-parti">{openRow.label}</span>
            <span className="tiroir-compte">
              {attente
                ? `${deputies.length} député·es élu·es le ${attente.electionLibelle}`
                : `${deputies.length} député·es qui ont pris la parole`}
            </span>
            {!attente && <span className="tiroir-faces" role="group" aria-label="Face des cartes">
              {(["recto", "verso"] as const).map((f) => (
                <button key={f} type="button" aria-pressed={face === f} onClick={() => { setFace(f); setFlipped(null); }}>
                  {f === "verso" ? "Verso" : "Recto"}
                </button>
              ))}
            </span>}
          </div>

          {deputies.length > 0 ? (
            // Une clé par parti : changer de parti repart de la première carte
            // (le présentoir gardait sinon le défilement du parti précédent).
            <div className="tiroir-presentoir" key={openRow.key}>
              {deputies.map((dep) => (
                <div
                  className="carte-colonne"
                  key={dep.id}
                  style={{ ["--pc" as string]: openRow.color }}
                >
                  {attente ? <CarteEnAttente deputy={dep} party={openRow.key} color={openRow.color} cartes={cartes} contexte={contexte} /> : <DeputyCardMemo
                    deputy={dep}
                    party={openRow.key}
                    color={openRow.color}
                    maxAbsTone={maxAbsTone}
                    flipped={(face === "verso") !== (flipped === dep.id)}
                    onFlip={basculer}
                    cartes={cartes}
                    contexte={contexte}
                  />}
                  {dep.affiliationHistory && (
                    <ParliamentaryHistory segments={dep.affiliationHistory} />
                  )}
                  <LienAgoraPlus deputy={dep} />
                </div>
              ))}
            </div>
          ) : (
            <p className="tiroir-vide">
              {attente
                ? `${openRow.label}\u00a0: aucune personne élue le ${attente.electionLibelle}, donc pas de carte.`
                : openRow.aSiege === false
                ? `${openRow.label}\u00a0: aucune personne élue ne siégeait pendant cette période, donc pas de carte.`
                : `${openRow.label}\u00a0: aucune prise de parole pendant cette période, donc pas de carte.`}
            </p>
          )}
        </div>
      )}

    </div>
  );
}
