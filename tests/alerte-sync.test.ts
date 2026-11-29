import { describe, expect, it } from "vitest";

import { deciderAlerteSync, lireEtatAlerteSync } from "@/workers/api/src/alerte-sync-logic";

/**
 * Logique Sonar (AGENTS.md, règle 12) : l'alerte d'échec de sync-athena est
 * annoncée une fois, puis une fois au retour à la normale — plus à chaque
 * passe ratée (#1065).
 */
describe("deciderAlerteSync", () => {
  const T1 = "2026-11-26T20:14:00Z";
  const T2 = "2026-11-27T12:13:00Z";

  it("première passe ratée : annoncée", () => {
    const d = deciderAlerteSync({ enEchec: false }, ["polimetre_plus (délai dépassé)"], T1);
    expect(d.message).toContain("échec(s) : polimetre_plus (délai dépassé)");
    expect(d.etat).toEqual({ enEchec: true, depuis: T1, passesRatees: 1 });
  });

  it("passe ratée suivante : silence, la série est comptée", () => {
    const d = deciderAlerteSync({ enEchec: true, depuis: T1, passesRatees: 1 }, ["issues_score_day"], T2);
    expect(d.message).toBeNull();
    expect(d.etat).toEqual({ enEchec: true, depuis: T1, passesRatees: 2 });
  });

  it("retour à la normale : annoncé une fois, avec le nombre de passes ratées", () => {
    const d = deciderAlerteSync({ enEchec: true, depuis: T1, passesRatees: 4 }, [], T2);
    expect(d.message).toContain("rentré dans l'ordre après 4 passe(s) ratée(s) depuis " + T1);
    expect(d.etat).toEqual({ enEchec: false });
    expect(deciderAlerteSync(d.etat, [], T2).message).toBeNull();
  });

  it("passe réussie sans échec avant : rien à dire", () => {
    expect(deciderAlerteSync({ enEchec: false }, [], T1).message).toBeNull();
    expect(deciderAlerteSync(null, [], T1).message).toBeNull();
  });

  it("mémoire absente ou illisible : un échec est annoncé, jamais tu", () => {
    expect(deciderAlerteSync(null, ["x"], T1).message).not.toBeNull();
    expect(deciderAlerteSync(lireEtatAlerteSync("pas du json"), ["x"], T1).message).not.toBeNull();
  });
});

describe("lireEtatAlerteSync", () => {
  it("garde une mémoire bien formée, rejette le reste", () => {
    expect(lireEtatAlerteSync({ enEchec: true, depuis: "a", passesRatees: 2 })).toEqual({ enEchec: true, depuis: "a", passesRatees: 2 });
    expect(lireEtatAlerteSync({ enEchec: "oui" })).toBeNull();
    expect(lireEtatAlerteSync(null)).toBeNull();
  });
});
