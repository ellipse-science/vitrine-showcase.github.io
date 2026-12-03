// api.vitrinedemocratique.com — lecture des indicateurs de la Vitrine.
//
// Sert les AGRÉGATS DÉRIVÉS produits par les raffineurs (saillance des enjeux,
// couverture des partis, polimètre, agora), lus depuis Postgres (Neon).
// Cf. docs/reference/api-direction.md.
//
// TROIS PROPRIÉTÉS À NE PAS PERDRE
//
// 1. On ne requête JAMAIS Athena. Latence de plusieurs secondes à froid,
//    facturation au téraoctet scanné : chaque appel d'un client se traduirait
//    en facture imprévisible. Postgres répond en moins d'une milliseconde.
//
// 2. Les tables et colonnes exposées viennent de la LISTE BLANCHE ci-dessous,
//    dérivée de scripts/tables.json. Rien d'autre n'est atteignable, même en
//    devinant un nom de table — c'est ce qui empêche l'API de devenir un accès
//    SQL déguisé.
//
// 3. Les réponses sont mises en cache 4 h, la cadence du rafraîchissement.
//    Postgres ne voit donc qu'une poignée de requêtes par fenêtre quel que
//    soit le trafic : l'API monte en charge comme un CDN.
//
// API PRIVÉE depuis le 2026-08-26. Elle était en lecture publique le temps de
// la construire ; personne d'autre que nous ne l'utilise, et une API ouverte
// qu'on n'a pas voulu ouvrir est une surface offerte pour rien. Toute route
// de données exige désormais une clé : /v1/health, /v1/datasets et /v1/art
// comme les autres.
//
// UNE SEULE EXCEPTION, ET ELLE EST STRUCTURELLE : /v1/flappy/leaderboard. Le
// NAVIGATEUR du visiteur l'appelle à l'exécution (lib/flappyLeaderboard.ts),
// donc toute clé qu'on y mettrait serait publique par construction — c'est
// exactement l'erreur du jeton Upstash embarqué dans le bundle, corrigée par
// l'issue #499. La route reste donc anonyme, mais bornée : score plafonné,
// initiales assainies, validation côté serveur, et un TRUNCATE suffit à tout
// remettre à zéro.
//
// La racine « / » reste sans clé mais n'énumère plus rien.

import { neon } from '@neondatabase/serverless'
import { runSync } from './sync'
import { notifySlack, runAthenaSync, triggerDeployHooks, type SyncAthenaEnv } from './sync-athena'
import {
  CLE_ETAT_ALERTE_SYNC,
  deciderAlerte,
  etatSiNonLivre,
  lireEtatsAlertes,
  type CleAlerte,
  type EtatsAlertes,
} from './alerte-sync-logic'
import { santeDesTables } from './health-logic'
import { TABLES } from './tables'
import { authenticate, recordUsage } from './auth'
import { handleAdmin } from './admin'
import { handleArt, type ArtEnv } from './art'
import { handleFlappy } from './flappy'
import {
  cycleId,
  handleSnapshot,
  pruneSnapshots,
  putManifest,
  type SnapshotEnv,
} from './snapshot'
import type { SnapshotTableEntry } from './snapshot-logic'
import { publierSelectionUne, SOURCE_TABLE as HERO_SOURCE_TABLE } from './hero-selection'
import { ATHENA_SYNC_MINUTES, isTargetHourInNY, shouldRunAthenaSync } from './schedule'
import { ORCHESTRATION_MS, TRANCHE_MS, tempsRestant } from './delai'

interface Env extends SyncAthenaEnv, ArtEnv, SnapshotEnv {
  DATABASE_URL: string
  /** Domaine de l'organisation Zero Trust, p. ex. capp-vitrine.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string
  /** `aud` de l'application Access devant /admin. Lie le jeton à CETTE
   *  application : sans lui, un jeton émis pour le miroir dev ouvrirait
   *  l'administration. */
  ACCESS_AUD?: string
  CACHE_TTL_SECONDS?: string
  /** Force la synchro hors des heures visées. UNIQUEMENT pour l'éprouver en
   *  local via `wrangler dev --test-scheduled` : le garde-fou horaire rejette
   *  sinon tout déclenchement manuel qui ne tombe pas pile sur une heure de
   *  New York, ce qui rend la synchro intestable onze heures sur douze.
   *  Défini dans .dev.vars (non versionné), jamais en production. */
  SYNC_FORCE?: string
  /** Jeton interne de l'orchestration par tranches : le cron s'appelle
   *  lui-même sur /v1/sync-athena (chaque appel = un budget CPU neuf).
   *  Généré aléatoirement, posé par `wrangler secret put`, connu de
   *  personne d'autre que le Worker. */
  SYNC_INTERNAL_TOKEN?: string
  /** Service binding vers CE Worker (wrangler.toml). Indispensable : un
   *  fetch() du Worker vers son propre nom d'hôte ne lui revient jamais —
   *  Cloudflare coupe la boucle — et l'orchestration échouait en silence à
   *  chaque cycle (constaté le 2026-08-19 : six occurrences sans trace). */
  SELF?: Fetcher
}

/** Tables exposées, et colonnes sur lesquelles un filtre est accepté.
 *
 *  Liste blanche explicite plutôt que lecture du catalogue Postgres : une
 *  table ajoutée au schéma ne doit pas devenir publique par accident. Les noms
 *  reproduisent ceux de scripts/tables.json, qui EST le contrat public. */
const DATASETS: Record<string, { filters: string[]; order: string }> = {
  issues_score_day: { filters: ['date_montreal_tz', 'date_utc'], order: 'date_montreal_tz' },
  issues_score_week: { filters: ['date_montreal_tz', 'date_utc'], order: 'date_montreal_tz' },
  issues_score_month: { filters: ['date_montreal_tz', 'date_utc'], order: 'date_montreal_tz' },
  provincial_parties_salient_shadow_day: { filters: ['party', 'date_montreal_tz'], order: 'date_montreal_tz' },
  provincial_parties_salient_shadow_week: { filters: ['party', 'date_montreal_tz'], order: 'date_montreal_tz' },
  provincial_parties_salient_shadow_month: { filters: ['party', 'date_montreal_tz'], order: 'date_montreal_tz' },
  // Les cinq tables ci-dessous étaient SYNCHRONISÉES vers Neon (elles sont dans
  // TABLES, tables.ts) mais absentes d'ici, donc jamais servies : /v1/datasets
  // répondait 404 et le site retombait sur les fichiers du dépôt, en silence
  // (un console.warn au build). Le module des partis lisait donc DEUX sources à
  // la fois — sa table quotidienne par l'API, le reste par fichier — et rien ne
  // le signalait. Les deux listes doivent bouger ensemble ; le contrat reste
  // scripts/tables.json, où ces cinq tables sont `enabled: true`.
  provincial_parties_salient_shadow_intraday: { filters: ['party', 'date_montreal_tz'], order: 'date_montreal_tz' },
  provincial_parties_salient_shadow_by_media_day: { filters: ['party', 'media_id', 'date_montreal_tz'], order: 'date_montreal_tz' },
  provincial_parties_salient_shadow_by_media_week: { filters: ['party', 'media_id', 'date_montreal_tz'], order: 'date_montreal_tz' },
  provincial_parties_salient_shadow_by_media_month: { filters: ['party', 'media_id', 'date_montreal_tz'], order: 'date_montreal_tz' },
  parties_issues_salient_shadow_day: { filters: ['party', 'theme', 'date_montreal_tz'], order: 'date_montreal_tz' },
  agora_decideurs_qc: { filters: ['party', 'period_type'], order: 'period_start_date' },
  agora_decideurs_qc_deputes: { filters: ['party', 'deputy', 'period_type'], order: 'period_start_date' },
  // Dimension, pas une série temporelle : une ligne par intervalle
  // d'affiliation. Triée par date de DÉBUT d'intervalle, ce qui donne le
  // parcours d'un·e député·e dans l'ordre chronologique tel que le rend
  // ParliamentaryHistory (components/interactive/AssembleeVestiaire.tsx).
  agora_decideurs_qc_affiliations: { filters: ['party', 'deputy_id', 'district_id'], order: 'affiliation_start_date' },
  polimetre_plus: { filters: [], order: '' },
  headline_events_4h: { filters: [], order: '' },
}

const MAX_LIMIT = 5000
const DEFAULT_LIMIT = 1000

// Pas de conversion de types ici, et c'est voulu : le schéma stocke les
// chaînes telles qu'Athena les publie (`text`), et les entiers en `integer`
// plutôt qu'en `bigint`. L'aller-retour est donc fidèle au caractère près sans
// que l'API n'ait à reformater quoi que ce soit.
//
// La version précédente typait les dates en `date`/`timestamptz` et tentait de
// les restituer avec to_char. Impossible : la source mélange au moins trois
// formes — « 2026-06-12 », « 2026-07-31T20:01:35Z », « 2025-05-28 16:13 ». Un
// seul format de sortie ne pouvait pas les reproduire toutes.

function json(body: unknown, init: ResponseInit = {}, ttl = 0): Response {
  const headers = new Headers(init.headers)
  headers.set('content-type', 'application/json; charset=utf-8')
  headers.set('access-control-allow-origin', '*')
  if (ttl > 0) headers.set('cache-control', `public, max-age=${ttl}`)
  return new Response(JSON.stringify(body, null, 2) + '\n', { ...init, headers })
}

function problem(status: number, detail: string, extra: Record<string, unknown> = {}): Response {
  return json({ error: detail, ...extra }, { status })
}

export default {
  /** Cron Trigger : recharge Postgres depuis les JSON publiés, toutes les 4 h.
   *
   *  Le déclencheur est chez Cloudflare — précis à la minute, indépendant de la
   *  file d'attente de GitHub Actions. Voir sync.ts pour ce que cela découple
   *  réellement, et ce que cela ne découple pas. */
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // Douze déclenchements sont enregistrés — les heures UTC d'été ET celles
    // d'hiver — pour que l'horaire reste fixe à New York sans intervention
    // semestrielle. Six d'entre eux ressortent ici sans rien faire.
    const now = new Date(event.scheduledTime)

    // Les crons se distinguent par leur MINUTE :
    //   :02 = sync DIRECT Athena -> Postgres, la passe utile — neuf minutes
    //         après la publication du raffineur (:53), le temps que Glue et
    //         Athena rattrapent (calage du 09-09, cf. #570) ;
    //   :20 = la même chose, en FILET, pour les cycles où la cascade des
    //         raffineurs n'avait encore rien publié à :02 ;
    //   :00 = ancien chemin JSON publiés -> Postgres (retiré des crons).
    // Les deux passes visent les mêmes heures et ne se distinguent que par la
    // minute, d'où `shouldRunAthenaSync`, qui lit l'une puis juge l'autre.
    if ((ATHENA_SYNC_MINUTES as readonly number[]).includes(now.getUTCMinutes())) {
      if (env.SYNC_FORCE !== '1' && !shouldRunAthenaSync(now)) {
        console.log('sync-athena : hors heure visée à New York — ignoré')
        return
      }
      // Orchestration PAR TRANCHES : le cron s'appelle lui-même sur la route
      // HTTP, deux tables par appel — chaque appel est une invocation neuve
      // avec son propre budget CPU. La passe monolithique mourait après
      // 8 tables sur 15 (constaté le 2026-08-19) : même leçon que /v1/sync.
      // La règle TOUT OU RIEN vit ici, sur l'agrégat des tranches.
      ctx.waitUntil(
        (async () => {
          if (!env.SYNC_INTERNAL_TOKEN) {
            // Sans alerte, ce serait le GEL TOTAL SILENCIEUX : plus aucune
            // synchro, plus aucun build, et personne ne le sait — la classe
            // de panne la plus chère du chemin critique (audit 2026-08-19).
            await notifySlack(
              env,
              'sync-athena : SYNC_INTERNAL_TOKEN absent — orchestration impossible, le site ne se rafraîchit plus.',
            )
            console.error('SYNC_INTERNAL_TOKEN absent : orchestration impossible')
            return
          }
          // PAR LE SERVICE BINDING, jamais par fetch() global : un Worker qui
          // fetch son propre nom d'hôte ne se rappelle pas lui-même —
          // Cloudflare coupe la boucle — et c'est exactement pourquoi la
          // passe autonome n'a laissé aucune trace sur six cycles le
          // 2026-08-19 pendant que les mêmes tranches, appelées de
          // l'extérieur, réussissaient 15/15. Le binding invoque le Worker
          // pour de vrai, avec un budget CPU neuf par appel.
          if (!env.SELF) {
            await notifySlack(
              env,
              'sync-athena : service binding SELF absent — orchestration impossible, le site ne se rafraîchit plus.',
            )
            console.error('SELF absent : orchestration impossible')
            return
          }
          // MÉMOIRE DES ALERTES (logique Sonar, AGENTS.md règle 12, #1065) :
          // lue une fois dans R2, écrite une fois en fin de passe. Muette en cas
          // d'erreur de R2 : sans mémoire lisible, un problème est annoncé comme
          // avant ; une écriture ratée ne fait jamais échouer la passe.
          let memoire: EtatsAlertes = {}
          if (env.ART_BUCKET) {
            try {
              const obj = await env.ART_BUCKET.get(CLE_ETAT_ALERTE_SYNC)
              if (obj) memoire = lireEtatsAlertes(await obj.json())
            } catch (err) {
              console.warn('mémoire des alertes illisible :', err)
            }
          }
          const signaler = async (cle: CleAlerte, details: string[]): Promise<void> => {
            const avant = memoire[cle]
            const d = deciderAlerte(cle, avant, details, new Date().toISOString())
            // La transition n'est validée que si Slack a accepté le message :
            // sinon une annonce perdue laisserait les passes suivantes muettes.
            const livre = d.message ? await notifySlack(env, d.message) : true
            memoire[cle] = livre ? d.etat : etatSiNonLivre(avant, d.etat)
          }
          const ecrireMemoire = async (): Promise<void> => {
            if (!env.ART_BUCKET) return
            try {
              await env.ART_BUCKET.put(CLE_ETAT_ALERTE_SYNC, JSON.stringify(memoire), {
                httpMetadata: { contentType: 'application/json' },
              })
            } catch (err) {
              console.warn('mémoire des alertes non écrite :', err)
            }
          }

          const failed: string[] = []
          let synced = 0
          let offset: number | null = 0
          // IDENTIFIANT DE CYCLE, fabriqué ICI et passé à chaque tranche. Les
          // tranches sont des invocations séparées : elles ne peuvent pas se
          // mettre d'accord entre elles sur un nom de dossier. C'est lui qui
          // permet d'écrire l'instantané sous `data/snapshot/<cycle>/` et de
          // ne le rendre visible qu'à la fin, par le manifeste.
          const cycle = cycleId(now)
          const snapshotTables: Record<string, SnapshotTableEntry> = {}
          const snapshotSkipped: string[] = []
          // BUDGET DE L'ORCHESTRATION, et un délai PAR TRANCHE (cf. delai.ts) :
          // une tranche pendue coupait toute la passe sans rien dire d'utile
          // (« code had hung », 27 et 29 septembre 2026). Désormais elle échoue
          // à son délai, avec son offset, et la passe s'arrête proprement.
          const echeance = Date.now() + ORCHESTRATION_MS
          try {
            while (offset !== null) {
              const restant = tempsRestant(echeance)
              if (restant < 60_000) {
                failed.push(`orchestration : budget de ${ORCHESTRATION_MS / 60_000} min épuisé avant la tranche offset=${offset}`)
                break
              }
              const res = await env.SELF.fetch(
                `https://api.vitrinedemocratique.com/v1/sync-athena?offset=${offset}&limit=2&cycle=${cycle}`,
                {
                  method: 'POST',
                  headers: { Authorization: `Bearer interne:${env.SYNC_INTERNAL_TOKEN}` },
                  signal: AbortSignal.timeout(Math.min(TRANCHE_MS, restant)),
                },
              )
              if (!res.ok && res.status !== 207) {
                failed.push(`tranche offset=${offset} : HTTP ${res.status}`)
                break
              }
              const body = (await res.json()) as {
                synced: number
                failed: string[]
                snapshotSkipped?: string[]
                next: number | null
                tables?: { table: string; rows: number; snapshot?: SnapshotTableEntry }[]
              }
              synced += body.synced
              failed.push(...body.failed)
              snapshotSkipped.push(...(body.snapshotSkipped ?? []))
              for (const t of body.tables ?? []) {
                if (t.snapshot) snapshotTables[t.table] = t.snapshot
              }
              offset = body.next
            }
          } catch (err) {
            // Une exception ici (réseau, boucle coupée, JSON invalide) était
            // le SILENCE TOTAL : waitUntil l'avalait, ni Slack ni journal.
            const message = err instanceof Error ? err.message : String(err)
            failed.push(`orchestration (tranche offset=${offset}) : ${message}`)
          }
          console.log(`sync-athena (cron) : ${synced} tables, ${failed.length} échec(s)`)

          // MANIFESTE AVANT LES HOOKS, et l'ordre n'est pas cosmétique : un
          // hook déclenche un build, et ce build lit le manifeste. Publié
          // après, le build lirait le cycle PRÉCÉDENT — la même classe
          // d'erreur d'ordonnancement que l'incident du 2026-08-18, où la
          // prod se reconstruisait avant que la synchro n'ait écrit.
          //
          // PUBLIÉ MÊME QUAND DES TABLES ONT ÉCHOUÉ, et c'est délibéré. La
          // règle du tout ou rien protège les BUILDS : elle empêche de
          // publier un site à moitié rafraîchi. Le manifeste, lui, ne décrit
          // qu'une chose : ce que l'instantané CONTIENT. Une table absente en
          // est simplement absente, et le build la lit dans son fichier
          // publié — exactement ce qu'il faisait avant cette PR.
          //
          // Les avoir liés a été une vraie erreur, attrapée au premier cycle
          // réel (2026-08-26) : quatre tables de `tables.ts` n'existent pas
          // dans Postgres (« relation ... does not exist », DDL jamais
          // appliquée), donc `failed.length > 0` à CHAQUE passe, donc le
          // manifeste n'aurait jamais été publié. Un défaut préexistant et
          // sans rapport aurait rendu l'instantané inerte pour toujours.
          //
          // Les hooks, eux, restent gouvernés par le tout ou rien, plus bas.
          if (env.ART_BUCKET && Object.keys(snapshotTables).length > 0) {
            try {
              await putManifest(env.ART_BUCKET, {
                cycle,
                generated_at: new Date().toISOString(),
                source: 'cf-athena',
                tables: snapshotTables,
              })
              console.log(
                `instantané publié : cycle ${cycle}, ${Object.keys(snapshotTables).length} tables`,
              )
              // Une table hors instantané n'est PAS un échec : le build la
              // lit dans son fichier publié. Mais si personne ne le dit, la
              // dérive s'installe et l'économie fond table par table sans
              // que quiconque s'en aperçoive.
              // Logique Sonar : annoncé une fois, puis au retour dans la copie.
              // Une liste vide ne prouve le retour qu'après une passe COMPLÈTE :
              // une table hors copie qui échoue maintenant dans Athena sort de
              // `snapshotSkipped` pour entrer dans `failed`, sans être revenue.
              if (snapshotSkipped.length > 0 || failed.length === 0) {
                await signaler('hors-copie', snapshotSkipped)
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err)
              await notifySlack(env, `sync-athena : manifeste d'instantané en échec : ${message}`)
            }
          }

          // SÉLECTION DE LA UNE, PUBLIÉE AVANT LE BUILD (aws-refiners#490).
          //
          // `vitrine-art` lit aujourd'hui la Une sur le SITE DÉPLOYÉ, donc
          // derrière la file de build de Cloudflare Pages : quand un build est
          // sauté ou retardé, le raffineur illustre l'ANCIENNE Une, ou rien.
          // Mesuré du 29 août au 3 septembre 2026 : de 1 h 20 à 5 h par jour
          // d'édition sans illustration. Ici, la Une est connue à :02 — avant
          // le build — et déposée dans l'instantané du cycle.
          //
          // PERSONNE NE LA LIT ENCORE. On publie en parallèle ; le site
          // continue de calculer la sienne, et on compare les deux sur
          // plusieurs cycles avant de basculer quoi que ce soit. Basculer sans
          // preuve, c'est ce qui a produit la divergence de
          // vitrine-showcase#259.
          //
          // AVALE TOUT, ET SANS SLACK. Rien ne dépend encore de cet objet :
          // une alerte serait du bruit, et une exception qui remonterait
          // retiendrait les Deploy Hooks — c'est-à-dire figerait le site pour
          // un artefact que personne ne consomme. Le journal suffit.
          //
          // AVANT LES HOOKS, a dessein : le jour ou le build lira cette
          // selection, elle devra etre en place quand il demarre. La placer
          // ici maintenant evite de la deplacer plus tard, et le cout est une
          // lecture R2 plus un calcul en memoire.
          if (env.ART_BUCKET && snapshotTables[HERO_SOURCE_TABLE]) {
            try {
              const { published, selection } = await publierSelectionUne(env.ART_BUCKET, cycle)
              console.log(
                published
                  ? `selection de la Une publiee : cycle ${cycle}, ${selection?.event_id ?? 'aucune Une'}`
                  : `selection de la Une : ${HERO_SOURCE_TABLE} absente de l'instantane`,
              )
            } catch (err) {
              console.error(
                `selection de la Une : ${err instanceof Error ? err.message : String(err)}`,
              )
            }
          }

          // MÉNAGE AVANT LA GARDE D'ÉCHEC, et MUET. Avant la garde parce
          // qu'une passe partielle écrit quand même un cycle : si le ménage
          // vivait après le `return` ci-dessous, R2 grossirait sans fin tant
          // qu'une seule table échoue — c'est-à-dire, aujourd'hui, toujours.
          // Muet parce qu'un cycle non nettoyé ne coûte que quelques
          // mégaoctets, là où une exception ici ferait passer pour ratée une
          // passe réussie.
          if (env.ART_BUCKET) {
            try {
              const deleted = await pruneSnapshots(env.ART_BUCKET)
              if (deleted > 0) console.log(`instantané : ${deleted} objets périmés supprimés`)
            } catch (err) {
              console.warn('ménage des instantanés impossible :', err)
            }
          }

          // TOUT OU RIEN, POUR LES BUILDS SEULEMENT. Une table en échec ne
          // doit pas publier un site à moitié rafraîchi ; elle n'empêche pas
          // pour autant l'instantané d'exister (cf. plus haut).
          //
          // LOGIQUE SONAR (AGENTS.md règle 12, #1065) : l'échec est annoncé à
          // la première passe ratée, puis au retour à la normale — plus à
          // chaque passe.
          await signaler('sync', failed)
          if (failed.length > 0) {
            console.error(`sync-athena : échec(s) : ${failed.join(' ; ')} ; builds NON déclenchés.`)
            await ecrireMemoire()
            return
          }

          if (env.SYNC_TRIGGER_DEPLOYS === 'true') {
            let echecHook: string[] = []
            try {
              await triggerDeployHooks(env)
            } catch (err) {
              echecHook = [err instanceof Error ? err.message : String(err)]
            }
            await signaler('hook', echecHook)
          }
          await ecrireMemoire()
        })(),
      )
      return
    }

    if (env.SYNC_FORCE !== '1' && !isTargetHourInNY(now)) {
      console.log('déclenchement hors heure visée à New York — ignoré')
      return
    }

    ctx.waitUntil(
      runSync(env.DATABASE_URL).then(({ synced, failed }) => {
        console.log(`sync terminée : ${synced.length} tables, ${failed.length} en échec`)
        if (failed.length > 0) {
          console.error('tables en échec :', failed.map((f) => f.table).join(', '))
        }
      }),
    )
  },

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const ttl = Number(env.CACHE_TTL_SECONDS ?? '14400')


    // /admin d'abord : protégé par Cloudflare Access, jamais mis en cache, et
    // servi avant toute logique de clé d'API — un administrateur n'a pas de
    // clé, il a une identité.
    const seg = url.pathname.split('/').filter(Boolean)
    if (seg[0] === 'admin') {
      const sqlAdmin = neon(env.DATABASE_URL)
      const res = await handleAdmin(request, sqlAdmin, seg, env)
      res.headers.set('cache-control', 'no-store')
      return res
    }

    // /v1/snapshot — AVANT tout le reste, et surtout avant `neon(...)` : ce
    // chemin ne doit toucher Postgres à AUCUN moment, pas même pour vérifier
    // le jeton. C'est ce qui le rend insensible à une base indisponible —
    // la panne du 2026-08-26, où le build ne pouvait plus lire ses données
    // parce que la base qui les servait était hors quota. Cf. snapshot.ts.
    if (seg[0] === 'v1' && seg[1] === 'snapshot') {
      return handleSnapshot(request, env, seg.slice(2))
    }

    // /v1/art accepte PUT (téléversement du raffineur) et POST (publish) : il
    // doit être exempté du garde 405 global, comme les routes de synchro —
    // la leçon du 2026-08-19, où le garde avalait POST /v1/sync-athena.
    const isSync = seg[0] === 'v1' && (seg[1] === 'sync' || seg[1] === 'sync-athena')
    const isArt = seg[0] === 'v1' && seg[1] === 'art'
    // /v1/flappy accepte POST (soumission de score, anonyme) : exempté du
    // garde 405 comme les routes de synchro et d'art.
    const isFlappy = seg[0] === 'v1' && seg[1] === 'flappy'
    if (!isSync && !isArt && !isFlappy && request.method !== 'GET' && request.method !== 'HEAD') {
      return problem(405, 'Seules les requêtes GET sont acceptées.')
    }

    // Le cache d'abord : c'est lui qui absorbe la charge. Une réponse servie
    // ici ne touche jamais Postgres.
    //
    // `Cache-Control: no-cache` court-circuite ce cache, selon la sémantique
    // HTTP habituelle. Le build du site s'en sert : il veut les données du
    // cycle courant, pas une réponse vieille de quatre heures. Sans cela, un
    // correctif de format restait invisible au build jusqu'à expiration — ce
    // qui est exactement ce qui s'est produit la première fois.
    const noCache = (request.headers.get('cache-control') ?? '').includes('no-cache')
    const cache = caches.default
    if (!noCache) {
      const cached = await cache.match(request)
      if (cached) return cached
    }

    // Contrepartie du match ci-dessus, LONGTEMPS MANQUANTE : rien n'entrait
    // jamais dans le cache, donc le match ne trouvait jamais rien et chaque
    // requête publique descendait jusqu'à Postgres (audit 2026-08-19). À
    // appeler sur les réponses publiques dont l'en-tête cache-control fait
    // foi ; jamais sur les réponses à clé (elles dépendent de l'appelant).
    const cachePublic = (res: Response): Response => {
      if (request.method === 'GET' && res.status === 200) {
        ctx.waitUntil(cache.put(request, res.clone()))
      }
      return res
    }

    const sql = neon(env.DATABASE_URL)
    const segments = url.pathname.split('/').filter(Boolean)

    try {
      // POST /v1/sync — recharge Postgres depuis les JSON publiés, à la demande.
      //
      // POURQUOI CETTE ROUTE EXISTE. Le cron seul ne suffit pas : refresh-data
      // publie les JSON puis pousse sur `prod`, ce qui déclenche le
      // déploiement dans la minute. Si la synchro n'a lieu que sur son propre
      // horaire, le build lit l'API à un moment où elle contient encore le
      // cycle précédent — c'est la régression observée le 2026-08-18.
      //
      // refresh-data appelle donc cette route APRÈS avoir commité sur main et
      // AVANT de pousser sur `prod`. L'ordre devient garanti au lieu d'espéré,
      // et le cron ne sert plus que de filet.
      //
      // Réservée aux clés portant la portée `sync` : ce n'est pas une lecture,
      // c'est une écriture qui remplace le contenu de dix-neuf tables.
      if (segments[0] === 'v1' && segments[1] === 'sync') {
        if (request.method !== 'POST') {
          return problem(405, 'Utilisez POST pour déclencher une synchronisation.')
        }
        const auth = await authenticate(sql, request, 'sync')
        if (!auth.ok) return problem(auth.status, auth.error)

        // Par TRANCHES : un gestionnaire `fetch` n'a que 10 ms de CPU sur le
        // plan gratuit, là où le cron en a 30 s. Quatre tables par appel
        // passent confortablement ; l'appelant rappelle avec `next` jusqu'à
        // recevoir null.
        const offset = Math.max(0, Number(url.searchParams.get('offset') ?? '0') || 0)
        const limit = Math.min(
          Math.max(1, Number(url.searchParams.get('limit') ?? '4') || 4),
          15,
        )

        const started = Date.now()
        const { synced, failed, total, next } = await runSync(env.DATABASE_URL, {
          offset,
          limit,
        })
        return json(
          {
            synced: synced.length,
            tables: synced,
            failed: failed.map((f) => f.table),
            offset,
            total,
            next,
            seconds: Math.round((Date.now() - started) / 1000),
          },
          { status: failed.length > 0 ? 207 : 200 },
        )
      }

      // Déclenchement manuel du sync DIRECT Athena (chaîne émancipée). Même
      // contrat de tranches que /v1/sync, mais le travail CPU par table est
      // plus lourd (analyse des pages Athena) : défaut à 2 tables par appel.
      // Les deux passes du cron (:02 et :20) font la passe complète ; cette
      // route sert la phase d'ombre et les reprises.
      if (segments[0] === 'v1' && segments[1] === 'sync-athena') {
        if (request.method !== 'POST') {
          return problem(405, 'Utilisez POST pour déclencher une synchronisation.')
        }
        // Deux voies d'entrée : le jeton INTERNE de l'orchestrateur du cron
        // (le Worker s'appelle lui-même par tranches), ou une clé d'API de
        // portée sync pour les déclenchements manuels.
        const authHeader = request.headers.get('authorization') ?? ''
        const interne =
          Boolean(env.SYNC_INTERNAL_TOKEN) &&
          authHeader === `Bearer interne:${env.SYNC_INTERNAL_TOKEN}`
        if (!interne) {
          const auth = await authenticate(sql, request, 'sync')
          if (!auth.ok) return problem(auth.status, auth.error)
        }

        const offset = Math.max(0, Number(url.searchParams.get('offset') ?? '0') || 0)
        const limit = Math.min(
          Math.max(1, Number(url.searchParams.get('limit') ?? '2') || 2),
          15,
        )

        // Le cycle vient de l'orchestrateur (il fabrique l'identifiant et le
        // passe à chaque tranche). Absent — reprise manuelle d'une tranche —
        // la table est réécrite dans Postgres mais PAS déposée dans
        // l'instantané : ce serait ajouter une table d'un cycle dans le
        // dossier d'un autre, donc mélanger deux passes sous un même
        // manifeste. Une reprise partielle se rattrape au cycle suivant.
        const cycle = url.searchParams.get('cycle') ?? undefined

        const started = Date.now()
        const { synced, failed, snapshotSkipped, total, next } = await runAthenaSync(env, {
          offset,
          limit,
          cycle,
        })
        return json(
          {
            synced: synced.length,
            tables: synced,
            // Table ET cause : l'alerte Slack disait seulement « agora_decideurs_qc », la
            // cause (« Connection terminated unexpectedly ») restait dans les journaux.
            failed: failed.map((f) => `${f.table} (${f.error})`),
            snapshotSkipped,
            offset,
            total,
            next,
            seconds: Math.round((Date.now() - started) / 1000),
          },
          { status: failed.length > 0 ? 207 : 200 },
        )
      }

      // /v1/art/* — l'illustration de la Une des unes (R2). Lecture publique,
      // écriture sous clé `sync`, publication conditionnelle. Cf. art.ts.
      // /v1/flappy/leaderboard — classement du jeu caché (issue #499). Lecture
      // publique cachée 60 s, soumission anonyme validée serveur. Cf. flappy.ts.
      if (segments[0] === 'v1' && segments[1] === 'flappy' && segments[2] === 'leaderboard') {
        return handleFlappy(request, ctx, sql)
      }

      if (segments[0] === 'v1' && segments[1] === 'art') {
        // LA QUEUE ENTIÈRE, pas seulement `segments[2]` : les pochettes des
        // partis vivent sous `partis/<jour>/<parti>.<ext>`, un chemin à trois
        // segments. Tronqué, il arrivait à handleArt comme « partis » tout
        // court, donc 404. La validation reste stricte côté art.ts : la liste
        // blanche des noms figés d'un côté, une expression régulière fermée
        // pour les pochettes de l'autre.
        return handleArt(request, env, ctx, sql, segments.slice(2).join('/'))
      }

      // GET /v1/health — fraîcheur par table. C'est ce qui rend détectable une
      // synchro muette : des données figées qui ont l'air vivantes.
      if (segments[0] === 'v1' && segments[1] === 'health') {
        const auth = await authenticate(sql, request, null)
        if (!auth.ok) return problem(auth.status, auth.error)

        const rows = await sql`
          SELECT table_name, synced_at, row_count, source
          FROM vitrine.sync_state ORDER BY table_name`
        // SEULES LES TABLES QU'ON SYNCHRONISE COMPTENT (health-logic.ts) : une
        // table retirée garde sa ligne, figée, et faisait juger toute l'API
        // périmée par le build — six jours de repli sur les fichiers (10-09).
        const { suivies, horsSynchro, plusAncienne } = santeDesTables(
          rows,
          TABLES.map((t) => t.name),
        )
        // PAS de cache partagé : la réponse est sous clé, et `caches.default`
        // est commun à tous les appelants — cf. le commentaire de cachePublic.
        return json({
          status: 'ok',
          tables: suivies.length,
          oldest_sync: plusAncienne,
          sync_state: suivies,
          hors_synchro: horsSynchro,
        })
      }

      // GET /v1/datasets — ce que l'API expose, et comment le filtrer.
      // `!segments[2]` est indispensable : sans lui cette route intercepte
      // aussi /v1/datasets/{nom} et renvoie l'index à la place des lignes.
      if (segments[0] === 'v1' && segments[1] === 'datasets' && !segments[2]) {
        const auth = await authenticate(sql, request, null)
        if (!auth.ok) return problem(auth.status, auth.error)

        return json({
          datasets: Object.entries(DATASETS).map(([name, spec]) => ({
            name,
            filters: spec.filters,
            path: `/v1/datasets/${name}`,
          })),
        })
      }

      // GET /v1/datasets/:name?from=&to=&party=&limit=&offset=
      if (segments[0] === 'v1' && segments[1] === 'datasets' && segments[2]) {
        const name = segments[2]
        const spec = DATASETS[name]
        if (!spec) {
          return problem(404, `Jeu de données inconnu : ${name}`, {
            available: Object.keys(DATASETS),
          })
        }

        // Les données sont le produit : la lecture d'un jeu demande une clé.
        // /v1/health et /v1/datasets restent ouverts — l'un sert à surveiller,
        // l'autre à découvrir ce qui existe, et ni l'un ni l'autre ne livre de
        // donnée.
        const auth = await authenticate(sql, request, name)
        if (!auth.ok) return problem(auth.status, auth.error)

        const limit = Math.min(Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT) || DEFAULT_LIMIT, MAX_LIMIT)
        const offset = Math.max(Number(url.searchParams.get('offset') ?? '0') || 0, 0)

        // Les identifiants viennent de la liste blanche, jamais de l'URL ; les
        // VALEURS passent en paramètres liés. Aucune entrée de l'utilisateur
        // n'est concaténée dans le SQL.
        const wheres: string[] = []
        const params: unknown[] = []

        for (const col of spec.filters) {
          const value = url.searchParams.get(col)
          if (value !== null) {
            params.push(value)
            wheres.push(`"${col}" = $${params.length}`)
          }
        }
        if (spec.order) {
          const from = url.searchParams.get('from')
          const to = url.searchParams.get('to')
          if (from) { params.push(from); wheres.push(`"${spec.order}" >= $${params.length}`) }
          if (to) { params.push(to); wheres.push(`"${spec.order}" <= $${params.length}`) }
        }

        const where = wheres.length ? `WHERE ${wheres.join(' AND ')}` : ''
        const orderBy = spec.order ? `ORDER BY "${spec.order}" DESC` : ''
        params.push(limit, offset)

        const query =
          `SELECT * FROM vitrine."${name}" ${where} ${orderBy} ` +
          `LIMIT $${params.length - 1} OFFSET $${params.length}`

        const rows = await sql.query(query, params)
        const state = await sql`
          SELECT synced_at, row_count FROM vitrine.sync_state WHERE table_name = ${name}`

        const response = json(
          {
            dataset: name,
            synced_at: state[0]?.synced_at ?? null,
            total_rows: state[0]?.row_count ?? null,
            count: rows.length,
            limit,
            offset,
            rows,
          },
          {},
          ttl,
        )
        ctx.waitUntil(recordUsage(sql, auth.key.id, name, rows.length))

        // PAS de mise en cache partagée ici : la réponse dépend de la clé
        // (portées, quotas), et `caches.default` est commun à tous les
        // appelants. Une réponse servie à une clé ne doit jamais être resservie
        // à une autre. Le cache reste en place pour /v1/datasets, qui ne
        // dépend d'aucune clé.
        return response
      }

      // Racine : reste SANS clé, mais ne dit plus rien d'exploitable.
      //
      // Elle listait les routes et annonçait « sans authentification » : une
      // carte du trésor pour qui tombe sur le domaine. On garde une réponse
      // lisible plutôt qu'un 401 sec — quelqu'un qui ouvre l'adresse dans un
      // navigateur doit comprendre qu'il n'y a rien à voir — mais elle
      // n'énumère plus rien. Aucun appel à Postgres non plus : inutile de
      // faire travailler la base pour une carte de visite.
      if (segments.length === 0) {
        return cachePublic(json(
          {
            name: 'API Vitrine démocratique',
            version: 'v1',
            access: 'privée',
            note: "Accès réservé. Toutes les routes de données exigent une clé d'API.",
            contact: 'https://vitrinedemocratique.com',
          },
          {},
          ttl,
        ))
      }

      // On n'énumère plus les routes ici non plus, pour la même raison.
      return problem(404, 'Route inconnue.')
    } catch (err) {
      // On ne renvoie jamais le message d'erreur brut : il peut contenir la
      // chaîne de connexion ou des noms internes.
      console.error('API error:', err)
      return problem(500, 'Erreur interne.')
    }
  },
}
