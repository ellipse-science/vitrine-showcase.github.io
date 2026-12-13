import { describe, it, expect } from "vitest";
import fs from "node:fs";
import { lienAgoraPlus } from "@/lib/data/agoraPlus";

// CHAQUE CARTE RENVOIE À SA FICHE AGORA+ (poltext.org). La table relie
// l'identifiant de l'Assemblée nationale au slug de poltext : un·e élu·e de la
// 43e ou de la 44e sans entrée perdrait son lien sans que rien ne casse.

const lire = <T,>(p: string) => JSON.parse(fs.readFileSync(p, "utf8")) as T;

describe("lienAgoraPlus", () => {
  it("donne l'adresse de la fiche, par l'identifiant de l'Assemblée", () => {
    expect(lienAgoraPlus("17827")).toBe("https://www.poltext.org/fr/agora-plus/deputes/agnes-grondin/");
    // Nom différent dans la Vitrine (« Brigitte B. Garceau ») : l'identifiant tranche.
    expect(lienAgoraPlus("19271")).toBe("https://www.poltext.org/fr/agora-plus/deputes/brigitte-garceau/");
  });

  it("ne donne rien pour un identifiant inconnu", () => {
    expect(lienAgoraPlus("lac-saint-jean|Eric Girard")).toBeNull();
  });

  it("couvre tous les élu·es de l'archive de la 43e", () => {
    const rows = lire<{ deputy_id: string; deputy: string }[]>("data/archive-assemblee-43e/agora_decideurs_qc_deputes.json");
    const sans = [...new Set(rows.filter((r) => r.deputy !== "La Présidente" && !lienAgoraPlus(String(r.deputy_id))).map((r) => r.deputy))];
    expect(sans).toEqual([]);
  });

  it("couvre tous les élu·es de la 44e (index des portraits)", () => {
    const index = lire<{ deputy_id?: string; nom: string; asset_slug: string }[] | { deputes: { deputy_id?: string; nom: string; asset_slug: string }[] }>("public/images/deputes/index.json");
    const liste = Array.isArray(index) ? index : index.deputes;
    const actuels = liste.filter((p) => p.deputy_id && !p.asset_slug.startsWith("historique/"));
    expect(actuels.length).toBeGreaterThanOrEqual(125);
    expect(actuels.filter((p) => !lienAgoraPlus(String(p.deputy_id))).map((p) => p.nom)).toEqual([]);
  });
});
