import { describe, expect, it, vi } from "vitest";
import { AssembleeSection } from "@/components/sections/AssembleeSection";
import type { CartesSite } from "@/lib/cartes/site";

// Revue d'Adrien sur vitrine#1054 : dès qu'Agora publie le premier Journal des
// débats de la 44e, la vue d'attente disparaît (legislatureCourante) et
// AssembleeSection ne préparait plus AUCUNE carte. Les élu·es qui ont parlé
// doivent garder la carte de la fabrique, avec le profil de la 44e (édition,
// fonctions, mandat) et non celui de la 43e.
const parti = (period_type: string, period_start_date: string) => ({
  period_type, period_start_date, period_end_date: "2026-12-01", party: "pq",
  n_interventions: 2, word_count: 900, lexical_richness: 0.8, tone_score: 0.1, economy_and_labour: 1,
});
const elu = (period_type: string, period_start_date: string, deputy_id: string, district_id: string, deputy: string, word_count: number) => ({
  ...parti(period_type, period_start_date), deputy_id, district_id, deputy, n_interventions: 1, word_count,
  signature_word: "NA", signature_word_context: "NA",
});
const periodes = [["last_pdq", "2026-12-01"], ["session", "2026-12-01"], ["legislature", "2026-10-05"]] as const;

vi.mock("@/lib/data/source", async (original) => ({
  ...(await original<typeof import("@/lib/data/source")>()),
  readDatasetText: async (fichier: string) => {
    if (fichier.endsWith("/agora_decideurs_qc.json")) return JSON.stringify(periodes.map(([p, d]) => parti(p, d)));
    if (fichier.endsWith("/agora_decideurs_qc_deputes.json")) {
      return JSON.stringify(periodes.flatMap(([p, d]) => [
        elu(p, d, "19289", "camille-laurin", "Paul St-Pierre Plamondon", 600),
        elu(p, d, "12189", "sanguinet", "Alain Therrien", 300),
      ]));
    }
    return "[]";
  },
}));

describe("les cartes de la 44e après sa première séance", async () => {
  const element = await AssembleeSection();
  const props = element!.props as { data: { legislatureCourante?: number; prochaine?: unknown }; cartes?: CartesSite };

  it("passe bien en législature courante, sans vue d'attente", () => {
    expect(props.data.legislatureCourante).toBe(44);
    expect(props.data.prochaine).toBeUndefined();
  });

  it("prépare une carte pour chaque élu·e qui a parlé, dans chaque période", () => {
    for (const [periode] of periodes) {
      const cartes = props.cartes?.parPeriode[periode]?.cartes ?? [];
      expect(cartes.map((c) => c.elu).sort()).toEqual(["camille-laurin", "sanguinet"]);
    }
  });

  it("tire ses cartes du profil de la 44e, pas de la 43e", () => {
    const cartes = props.cartes!.parPeriode.legislature!.cartes;
    const pm = cartes.find((c) => c.elu === "camille-laurin")!;
    expect(cartes.every((c) => c.edition.startsWith("44e législature"))).toBe(true);
    expect(pm.codeFonction).toBe("PM");
    expect(pm.chef?.titre).toMatch(/^Premier ministre/);
    expect(pm.mandat).toBe("Élu le 5 octobre 2026");
    // Sanguinet était le siège de la première ministre dans la 43e.
    expect(cartes.find((c) => c.elu === "sanguinet")!.chef).toBeUndefined();
    expect(props.cartes!.libelles.legislature.date).toBe("depuis 2026");
  });
});
