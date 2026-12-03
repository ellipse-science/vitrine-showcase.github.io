import { describe, expect, it } from "vitest";

import {
  deciderAlerte,
  deciderAlerteSync,
  etatSiNonLivre,
  heureMontreal,
  lireEtatAlerteSync,
  lireEtatsAlertes,
  messageEchecSync,
  trierEchecs,
} from "@/workers/api/src/alerte-sync-logic";

/**
 * Logique Sonar (AGENTS.md, règle 12) : les alertes du Worker sont annoncées
 * une fois, puis une fois au retour à la normale — plus à chaque passe ratée
 * (#1065). Les échecs ci-dessous sont recopiés des messages réels de
 * #77_vitrine_sonar du 2 déc. 2026.
 */
const DELAI_1 = "issues_score_day (Athena GetQueryResults : délai dépassé (30000 ms))";
const DELAI_2 = "polimetre_plus (Athena StartQueryExecution : délai dépassé (30000 ms))";
const AUTRE = "tranche offset=4 : HTTP 500";

// 3 déc. 2026, 01 h 01 UTC = 2 déc., 20 h 01 à Montréal (heure normale, UTC−5).
const T1 = "2026-12-03T01:01:00Z";
const T2 = "2026-12-03T05:02:00Z";

describe("heureMontreal", () => {
  it("écrit l'heure de Montréal, pas l'heure UTC", () => {
    expect(heureMontreal(T1)).toBe("2 déc. à 20 h 01");
    expect(heureMontreal(T2)).toBe("3 déc. à 0 h 02");
  });

  it("n'ajoute pas de point aux mois courts", () => {
    expect(heureMontreal("2026-05-12T16:30:00Z")).toBe("12 mai à 12 h 30");
  });
});

describe("trierEchecs", () => {
  it("sépare les délais d'Athena des autres échecs", () => {
    expect(trierEchecs([DELAI_1, AUTRE, DELAI_2])).toEqual({
      delaiAthena: ["issues_score_day", "polimetre_plus"],
      autres: [AUTRE],
    });
  });

  it("reconnaît aussi les délais relancés (#1073) et l'attente d'une requête", () => {
    // Formes produites par delai.ts (avecRelance) et athena.ts.
    const relance = "headline_events_4h (Athena GetQueryResults (2 tentatives) : délai dépassé (30000 ms))";
    const attente = "issues_score_week (Requête Athena 1a2b-3c : délai dépassé (120000 ms))";
    expect(trierEchecs([relance, attente])).toEqual({
      delaiAthena: ["headline_events_4h", "issues_score_week"],
      autres: [],
    });
    expect(messageEchecSync([relance], T1)).not.toContain("tentatives");
  });
});

describe("etatSiNonLivre", () => {
  it("annonce refusée par Slack : redevient à annoncer, le compte avance", () => {
    const avant = { enEchec: true, depuis: T1, passesRatees: 1, annonce: false };
    const d = deciderAlerteSync(avant, [DELAI_1], T2);
    expect(d.message).not.toBeNull();
    const garde = etatSiNonLivre(avant, d.etat);
    expect(garde).toEqual({ enEchec: true, depuis: T1, passesRatees: 2, annonce: false });
    // La passe ratée suivante réessaie l'annonce.
    expect(deciderAlerteSync(garde, [DELAI_1], T2).message).not.toBeNull();
  });

  it("« rétablie » refusé par Slack : la série reste ouverte et annoncée", () => {
    const avant = { enEchec: true, depuis: T1, passesRatees: 3, annonce: true };
    const d = deciderAlerteSync(avant, [], T2);
    expect(d.message).toContain("rétablie");
    const garde = etatSiNonLivre(avant, d.etat);
    expect(garde).toEqual(avant);
    // La passe réussie suivante réessaie le « rétablie ».
    expect(deciderAlerteSync(garde, [], T2).message).toContain("rétablie");
  });
});

describe("messageEchecSync", () => {
  it("dit quoi, depuis quand, l'effet et quoi faire, en mots", () => {
    const m = messageEchecSync([DELAI_1, DELAI_2], T1);
    expect(m).toContain("la synchro Athena → site échoue");
    expect(m).toContain("depuis le 2 déc. à 20 h 01");
    expect(m).toContain("2 table(s) n'ont pas répondu à temps dans Athena");
    expect(m).toContain("issues_score_day, polimetre_plus");
    expect(m).toContain("Effet :");
    expect(m).toContain("Quoi faire :");
    expect(m).not.toContain("GetQueryResults");
    expect(m).not.toContain("30000 ms");
  });

  it("garde tel quel un échec qui n'est pas un délai d'Athena", () => {
    expect(messageEchecSync([AUTRE], T1)).toContain(`• ${AUTRE}`);
  });
});

describe("deciderAlerte", () => {
  const OK = { enEchec: false };

  it("première passe ratée : silence, la passe de secours peut la rattraper", () => {
    const d = deciderAlerteSync(OK, [DELAI_1], T1);
    expect(d.message).toBeNull();
    expect(d.etat).toEqual({ enEchec: true, depuis: T1, passesRatees: 1, annonce: false });
  });

  it("panne rattrapée par la passe de secours : aucun message du tout", () => {
    const d1 = deciderAlerteSync(OK, [DELAI_1], T1);
    const d2 = deciderAlerteSync(d1.etat, [], T2);
    expect(d2.message).toBeNull();
    expect(d2.etat).toEqual({ enEchec: false });
  });

  it("deuxième passe ratée de suite : annoncée en orange, datée de la première", () => {
    const d1 = deciderAlerteSync(OK, [DELAI_1], T1);
    const d2 = deciderAlerteSync(d1.etat, [DELAI_2], T2);
    expect(d2.message).toContain(":large_orange_circle:");
    expect(d2.message).not.toContain(":red_circle:");
    expect(d2.message).toContain("depuis le 2 déc. à 20 h 01");
    expect(d2.message).toContain("polimetre_plus");
    expect(d2.etat).toEqual({ enEchec: true, depuis: T1, passesRatees: 2, annonce: true });
  });

  it("passes ratées suivantes : silence, la série est comptée", () => {
    const d = deciderAlerteSync({ enEchec: true, depuis: T1, passesRatees: 2, annonce: true }, [DELAI_1], T2);
    expect(d.message).toBeNull();
    expect(d.etat).toEqual({ enEchec: true, depuis: T1, passesRatees: 3, annonce: true });
  });

  it("retour à la normale après une annonce : dit une fois, avec la durée de la série", () => {
    const d = deciderAlerteSync({ enEchec: true, depuis: T1, passesRatees: 5, annonce: true }, [], T2);
    expect(d.message).toContain(":large_green_circle:");
    expect(d.message).toContain("synchro Athena → site rétablie");
    expect(d.message).toContain("après 5 passe(s) en problème depuis le 2 déc. à 20 h 01");
    expect(d.etat).toEqual({ enEchec: false });
    expect(deciderAlerteSync(d.etat, [], T2).message).toBeNull();
  });

  it("semaine du 25 nov. au 2 déc. rejouée : 3 pannes annoncées, 3 retours, 6 messages", () => {
    // Reconstitué des 17 messages de #77_vitrine_sonar : R = passe ratée (un
    // message), o = passe suivante sans message. Pannes de deux passes ou plus :
    // 26 nov. 20 h, 28 nov. 4 h, 2 déc. de 12 h à 22 h ; les six autres sont
    // des passes isolées.
    const passes = "RoRRoRoRoRRoRoRoRoRRRRRRRo";
    let etat: ReturnType<typeof deciderAlerteSync>["etat"] = OK;
    const messages: string[] = [];
    for (const p of passes) {
      const d = deciderAlerteSync(etat, p === "R" ? [DELAI_1] : [], T1);
      etat = d.etat;
      if (d.message) messages.push(d.message);
    }
    expect(messages).toHaveLength(6);
  });

  it("passe réussie sans échec avant : rien à dire", () => {
    expect(deciderAlerteSync(OK, [], T1).message).toBeNull();
    expect(deciderAlerteSync(null, [], T1).message).toBeNull();
  });

  it("mémoire absente ou illisible : un échec est annoncé tout de suite, jamais tu", () => {
    expect(deciderAlerteSync(null, [DELAI_1], T1).message).not.toBeNull();
    expect(deciderAlerteSync(lireEtatAlerteSync("pas du json"), [DELAI_1], T1).message).not.toBeNull();
  });

  it("mémoire de l'ancienne version (sans `annonce`) : la série est tenue pour annoncée", () => {
    const ancienne = { enEchec: true, depuis: T1, passesRatees: 4 };
    expect(deciderAlerteSync(ancienne, [DELAI_1], T2).message).toBeNull();
    expect(deciderAlerteSync(ancienne, [], T2).message).toContain("rétablie");
  });

  it("tables hors de l'instantané : annoncé une fois, puis au retour", () => {
    const raison = "agora_decideurs_qc_affiliations : types de colonnes inconnus";
    const d1 = deciderAlerte("hors-copie", undefined, [raison], T1);
    expect(d1.message).toContain("1 table(s) hors de l'instantané");
    expect(d1.message).toContain(raison);
    expect(deciderAlerte("hors-copie", d1.etat, [raison], T2).message).toBeNull();
    expect(deciderAlerte("hors-copie", d1.etat, [], T2).message).toContain("de retour dans l'instantané");
  });

  it("Deploy Hook en échec : annoncé une fois, puis au retour", () => {
    const d1 = deciderAlerte("hook", undefined, ["Deploy hook prod a répondu 304"], T1);
    expect(d1.message).toContain("le Worker n'a pas pu lancer le build");
    expect(d1.message).toContain(":large_orange_circle:");
    expect(deciderAlerte("hook", d1.etat, ["Deploy hook prod a répondu 304"], T2).message).toBeNull();
    expect(deciderAlerte("hook", d1.etat, [], T2).message).toContain("répondent de nouveau");
  });
});

describe("lireEtatsAlertes", () => {
  it("garde une mémoire bien formée, rejette le reste", () => {
    expect(lireEtatAlerteSync({ enEchec: true, depuis: "a", passesRatees: 2 })).toEqual({ enEchec: true, depuis: "a", passesRatees: 2 });
    expect(lireEtatAlerteSync({ enEchec: "oui" })).toBeNull();
    expect(lireEtatAlerteSync(null)).toBeNull();
  });

  it("lit la mémoire des trois alertes et ignore une entrée abîmée", () => {
    expect(
      lireEtatsAlertes({ sync: { enEchec: true, depuis: T1, passesRatees: 3 }, hook: { enEchec: false }, "hors-copie": 42 }),
    ).toEqual({ sync: { enEchec: true, depuis: T1, passesRatees: 3 }, hook: { enEchec: false } });
  });

  it("accepte l'ancienne forme (un seul état, celui de la synchro)", () => {
    expect(lireEtatsAlertes({ enEchec: true, depuis: T1, passesRatees: 2 })).toEqual({
      sync: { enEchec: true, depuis: T1, passesRatees: 2 },
    });
  });

  it("mémoire illisible : vide, donc tout problème sera annoncé", () => {
    expect(lireEtatsAlertes("pas du json")).toEqual({});
    expect(lireEtatsAlertes(null)).toEqual({});
  });
});
