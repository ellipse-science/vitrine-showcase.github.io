/**
 * Logique Sonar appliquée à l'alerte « sync-athena : échec(s) » (AGENTS.md,
 * règle 12 ; issue #1065). Un problème NOUVEAU est annoncé une fois, puis une
 * fois quand il est réglé. Avant, le même message partait à chaque passe ratée
 * (quatre fois en deux jours pour le même délai Athena, 26 au 28 nov. 2026).
 *
 * Fichier PUR, sans type Workers : testé par tests/alerte-sync.test.ts, que
 * compile le tsconfig de la racine (même raison que snapshot-logic.ts).
 */

/** Mémoire de l'alerte, gardée dans R2 entre deux passes. */
export interface EtatAlerteSync {
  enEchec: boolean
  /** Heure ISO de la première passe ratée de la série en cours. */
  depuis?: string
  passesRatees?: number
}

/** Clé R2 de la mémoire. Hors du préfixe des instantanés : le ménage n'y touche pas. */
export const CLE_ETAT_ALERTE_SYNC = 'sonar/sync-athena-etat.json'

/**
 * Décide ce que la passe a le droit de dire.
 * `avant` vaut null quand la mémoire est absente ou illisible : dans le doute,
 * un échec est annoncé (un Sonar ne se tait jamais faute de mémoire).
 */
export function deciderAlerteSync(
  avant: EtatAlerteSync | null,
  echecs: string[],
  maintenant: string,
): { message: string | null; etat: EtatAlerteSync } {
  const etaitEnEchec = avant?.enEchec === true
  if (echecs.length > 0) {
    if (etaitEnEchec) {
      return {
        message: null,
        etat: {
          enEchec: true,
          depuis: avant?.depuis ?? maintenant,
          passesRatees: (avant?.passesRatees ?? 1) + 1,
        },
      }
    }
    return {
      message: `sync-athena : échec(s) : ${echecs.join(' ; ')} ; builds NON déclenchés. Prochain message au retour à la normale.`,
      etat: { enEchec: true, depuis: maintenant, passesRatees: 1 },
    }
  }
  if (etaitEnEchec) {
    const n = avant?.passesRatees ?? 1
    return {
      message: `sync-athena : rentré dans l'ordre après ${n} passe(s) ratée(s)${avant?.depuis ? ` depuis ${avant.depuis}` : ''}.`,
      etat: { enEchec: false },
    }
  }
  return { message: null, etat: { enEchec: false } }
}

/** Lit la mémoire telle qu'elle sort de R2. Tout ce qui n'a pas la bonne forme vaut null. */
export function lireEtatAlerteSync(brut: unknown): EtatAlerteSync | null {
  if (typeof brut !== 'object' || brut === null) return null
  const o = brut as Record<string, unknown>
  if (typeof o.enEchec !== 'boolean') return null
  return {
    enEchec: o.enEchec,
    depuis: typeof o.depuis === 'string' ? o.depuis : undefined,
    passesRatees: typeof o.passesRatees === 'number' ? o.passesRatees : undefined,
  }
}
