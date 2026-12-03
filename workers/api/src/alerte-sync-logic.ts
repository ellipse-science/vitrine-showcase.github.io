/**
 * Logique Sonar appliquée aux alertes du Worker (AGENTS.md, règle 12 ; issue
 * #1065). Un problème NOUVEAU est annoncé une fois, puis une fois quand il est
 * réglé. Avant, le même message partait à chaque passe ratée : 17 messages
 * « sync-athena : échec(s) » du 25 nov. au 2 déc. 2026 dans #77_vitrine_sonar,
 * pour une seule cause (Athena qui dépasse son délai de 30 s).
 *
 * Trois alertes ont chacune leur mémoire : l'échec de la synchro, les tables
 * laissées hors de l'instantané, et les Deploy Hooks en échec.
 *
 * ORANGE, PAS ROUGE : quand la synchro échoue, le site n'est pas figé — la passe
 * refresh-data le met à jour (le 2 déc. 2026, sept échecs et la page restait
 * fraîche). Le rouge « le site sert des données vieilles » appartient à la
 * garde de fraîcheur, qui voit le symptôme ; ces alertes-ci n'en voient qu'une
 * cause possible.
 *
 * SEUIL DE DEUX PASSES pour la synchro : chaque cycle a une passe à :02 et une
 * passe de secours à :20. Une panne que la passe de secours rattrape n'est pas
 * un problème réel ; l'annoncer, puis annoncer son retour, aurait donné ≈ 18
 * messages du 25 nov. au 2 déc. au lieu des 6 d'une panne qui dure.
 *
 * Un message dit, en mots : quoi, depuis quand (heure de Montréal), l'effet sur
 * le site et quoi faire. Le « réglé » part dans un NOUVEAU message : le Worker
 * écrit par webhook, et un webhook ne peut pas répondre dans un fil (il faudrait
 * le jeton du bot « sonar », secret à poser par un humain).
 *
 * Fichier PUR, sans type Workers : testé par tests/alerte-sync.test.ts, que
 * compile le tsconfig de la racine (même raison que snapshot-logic.ts).
 */

/** Mémoire d'une alerte, gardée dans R2 entre deux passes. */
export interface EtatAlerteSync {
  enEchec: boolean
  /** Heure ISO de la première passe ratée de la série en cours. */
  depuis?: string
  passesRatees?: number
  /** Le problème a-t-il été annoncé dans Slack ? Sans annonce, pas de « rétabli ». */
  annonce?: boolean
}

/** Les alertes du Worker qui ont une mémoire. */
export type CleAlerte = 'sync' | 'hors-copie' | 'hook'

export type EtatsAlertes = Partial<Record<CleAlerte, EtatAlerteSync>>

/** Clé R2 de la mémoire. Hors du préfixe des instantanés : le ménage n'y touche pas. */
export const CLE_ETAT_ALERTE_SYNC = 'sonar/sync-athena-etat.json'

const FUSEAU = 'America/Toronto'

/** « 2 déc. à 20 h 01 », heure de Montréal. */
export function heureMontreal(iso: string): string {
  const d = new Date(iso)
  const parties = new Intl.DateTimeFormat('fr-CA', {
    timeZone: FUSEAU,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)
  const p = (t: string) => parties.find((x) => x.type === t)?.value ?? ''
  // `month: 'short'` en fr-CA porte déjà son point quand il abrège (« déc. »),
  // et n'en a pas quand le mois est court (« mai », « juin »).
  return `${p('day')} ${p('month')} à ${Number(p('hour'))} h ${p('minute')}`
}

/** Échecs de la synchro, triés : les tables qu'Athena n'a pas servies à temps, et le reste. */
export function trierEchecs(echecs: string[]): { delaiAthena: string[]; autres: string[] } {
  const delaiAthena: string[] = []
  const autres: string[] = []
  for (const e of echecs) {
    // Trois formes réelles : « Athena GetQueryResults : … » (avant #1073),
    // « Athena GetQueryResults (2 tentatives) : … » (relance de #1073, delai.ts)
    // et « Requête Athena <id> : … » (attente de la requête, athena.ts).
    const m = /^(\S+) \((?:Athena \w+(?: \(\d+ tentatives\))?|Requête Athena \S+) : délai dépassé/.exec(e)
    if (m) delaiAthena.push(m[1])
    else autres.push(e)
  }
  return { delaiAthena, autres }
}

/** Le message d'une synchro ratée, en mots. */
export function messageEchecSync(echecs: string[], maintenant: string): string {
  const { delaiAthena, autres } = trierEchecs(echecs)
  const lignes = [`:large_orange_circle: *Vitrine — la synchro Athena → site échoue* (depuis le ${heureMontreal(maintenant)}, heure de Montréal)`]
  if (delaiAthena.length > 0) {
    lignes.push(
      `• ${delaiAthena.length} table(s) n'ont pas répondu à temps dans Athena (délai de 30 s dépassé) : ${delaiAthena.join(', ')}.`,
    )
  }
  for (const a of autres) lignes.push(`• ${a}`)
  lignes.push(
    "Effet : le Worker ne relance pas le site ; la mise à jour passe alors par refresh-data (GitHub Actions). Si le site cesse d'être à jour, la garde de fraîcheur le dira en rouge.",
    "Quoi faire : rien si la passe suivante réussit. Si ça dure, lire les journaux du Worker `vitrine-api`.",
    'Prochain message : quand une passe complète repasse.',
  )
  return lignes.join('\n')
}

const MESSAGES: Record<CleAlerte, { probleme: (details: string[], t: string) => string; regle: string }> = {
  sync: { probleme: messageEchecSync, regle: 'Vitrine — synchro Athena → site rétablie' },
  'hors-copie': {
    probleme: (details, t) =>
      [
        `:large_orange_circle: *Vitrine — ${details.length} table(s) hors de l'instantané* (depuis le ${heureMontreal(t)}, heure de Montréal)`,
        ...details.map((d) => `• ${d}`),
        "Effet : aucun sur le site, qui lit ces tables dans les fichiers publiés ; seule l'économie de l'instantané fond.",
        'Prochain message : quand toutes les tables rentrent dans la copie.',
      ].join('\n'),
    regle: "Vitrine — toutes les tables sont de retour dans l'instantané",
  },
  hook: {
    probleme: (details, t) =>
      [
        `:large_orange_circle: *Vitrine — données écrites, mais le Worker n'a pas pu lancer le build* (depuis le ${heureMontreal(t)}, heure de Montréal)`,
        ...details.map((d) => `• ${d}`),
        "Effet : la mise à jour passe alors par refresh-data (GitHub Actions). Si le site cesse d'être à jour, la garde de fraîcheur le dira en rouge.",
        'Prochain message : quand un Deploy Hook répond de nouveau.',
      ].join('\n'),
    regle: 'Vitrine — les Deploy Hooks répondent de nouveau',
  },
}

/** Passes ratées de suite avant d'annoncer. La synchro attend que la passe de secours échoue aussi. */
export const SEUIL_PASSES: Record<CleAlerte, number> = { sync: 2, 'hors-copie': 1, hook: 1 }

/**
 * Décide ce que la passe a le droit de dire pour une alerte.
 * `avant` vaut null ou undefined quand la mémoire est absente ou illisible :
 * dans le doute, un problème est annoncé tout de suite, sans attendre le seuil
 * (un Sonar ne se tait jamais faute de mémoire).
 */
export function deciderAlerte(
  cle: CleAlerte,
  avant: EtatAlerteSync | null | undefined,
  details: string[],
  maintenant: string,
): { message: string | null; etat: EtatAlerteSync } {
  const etaitEnEchec = avant?.enEchec === true
  // Une mémoire de l'ancienne forme (sans `annonce`) venait d'une version qui
  // annonçait dès la première passe ratée : la série a donc été annoncée.
  const dejaAnnonce = etaitEnEchec && avant?.annonce !== false
  if (details.length > 0) {
    const passesRatees = etaitEnEchec ? (avant?.passesRatees ?? 1) + 1 : 1
    const depuis = etaitEnEchec ? (avant?.depuis ?? maintenant) : maintenant
    const sansMemoire = avant === null || avant === undefined
    const annoncer = !dejaAnnonce && (sansMemoire || passesRatees >= SEUIL_PASSES[cle])
    return {
      message: annoncer ? MESSAGES[cle].probleme(details, depuis) : null,
      etat: { enEchec: true, depuis, passesRatees, annonce: dejaAnnonce || annoncer },
    }
  }
  if (dejaAnnonce) {
    const n = avant?.passesRatees ?? 1
    const depuis = avant?.depuis ? ` depuis le ${heureMontreal(avant.depuis)}` : ''
    return {
      message: `:large_green_circle: *${MESSAGES[cle].regle}* (${heureMontreal(maintenant)}), après ${n} passe(s) en problème${depuis}.`,
      etat: { enEchec: false },
    }
  }
  // Panne rattrapée avant le seuil, ou rien à dire : silence.
  return { message: null, etat: { enEchec: false } }
}

/**
 * État à garder quand Slack n'a PAS accepté le message (429, 503, réseau) :
 * la transition n'est pas validée, pour que la passe suivante réessaie, mais le
 * compte des passes avance. Une annonce perdue redevient « pas encore annoncée » ;
 * un « rétabli » perdu laisse la série ouverte et annoncée.
 */
export function etatSiNonLivre(
  avant: EtatAlerteSync | null | undefined,
  apres: EtatAlerteSync,
): EtatAlerteSync {
  if (apres.enEchec) return { ...apres, annonce: false }
  return avant ?? apres
}

/** Compatibilité : l'alerte de la synchro seule. */
export function deciderAlerteSync(
  avant: EtatAlerteSync | null,
  echecs: string[],
  maintenant: string,
): { message: string | null; etat: EtatAlerteSync } {
  return deciderAlerte('sync', avant, echecs, maintenant)
}

/** Lit la mémoire d'UNE alerte. Tout ce qui n'a pas la bonne forme vaut null. */
export function lireEtatAlerteSync(brut: unknown): EtatAlerteSync | null {
  if (typeof brut !== 'object' || brut === null) return null
  const o = brut as Record<string, unknown>
  if (typeof o.enEchec !== 'boolean') return null
  return {
    enEchec: o.enEchec,
    depuis: typeof o.depuis === 'string' ? o.depuis : undefined,
    passesRatees: typeof o.passesRatees === 'number' ? o.passesRatees : undefined,
    annonce: typeof o.annonce === 'boolean' ? o.annonce : undefined,
  }
}

/**
 * Lit la mémoire des trois alertes. Accepte l'ancienne forme (un seul état, celui
 * de la synchro), écrite par la première version de cette PR si elle a tourné.
 */
export function lireEtatsAlertes(brut: unknown): EtatsAlertes {
  const seul = lireEtatAlerteSync(brut)
  if (seul) return { sync: seul }
  if (typeof brut !== 'object' || brut === null) return {}
  const o = brut as Record<string, unknown>
  const etats: EtatsAlertes = {}
  for (const cle of ['sync', 'hors-copie', 'hook'] as const) {
    const e = lireEtatAlerteSync(o[cle])
    if (e) etats[cle] = e
  }
  return etats
}
