import { describe, expect, it } from "vitest";

import {
  ART_FILES,
  MAX_UPLOAD_BYTES,
  PARTY_SLUGS,
  REFERENCES_INDEX,
  UNE_INDEX_TITRES_DEFAUT,
  UNE_INDEX_TITRES_MAX,
  UNE_KEY_MAX_LENGTH,
  borneIndex,
  borneJoursPosterieurs,
  fenetreUne,
  heroKey,
  inventaireUne,
  jourMontreal,
  lireMetaUne,
  parsePochette,
  premierePochettePosterieure,
  parseReference,
  parseUne,
  publishDecision,
} from "@/workers/api/src/art-logic";

/* ───────────────────────────────────────────────────────────────────────────
   L'ILLUSTRATION PAR HISTOIRE (`une/<clé>.<ext>`) et les RÉFÉRENCES — même
   discipline que les pochettes : le parseur est le seul contrôle entre le
   réseau et le bucket, on éprouve autant les refus que les acceptations.
   ─────────────────────────────────────────────────────────────────────────── */
describe("parseUne (image rangée sous sa clé d'histoire)", () => {
  it("accepte une storyline et un event_id du pipeline, dans les quatre formats", () => {
    for (const key of [
      "story-voting-information-mailings-01a5194c",
      "story-caq-10963544",
      "20260903T150000Z-evt-frechette-holds-firm-french-only-3eb9c369",
    ]) {
      for (const ext of ["png", "webp", "avif", "json"]) {
        const ref = parseUne(`une/${key}.${ext}`);
        expect(ref, `${key}.${ext}`).toMatchObject({ key, ext });
        expect(ref?.contentType).toBeTruthy();
      }
    }
  });

  it("refuse tout ce qui n'est pas exactement une clé du pipeline", () => {
    const refuses = [
      "une/latest.png",                        // pas une clé
      "une/story-caq-10963544.gif",            // format non publié
      "une/Story-caq-10963544.png",            // casse
      "une/story-caq--10963544.png",           // tiret double
      "une/story-caq-10963544-.png",           // tiret final
      "une/story-caq-10963544/../x.png",       // remontée de chemin
      "une/../latest.png",                     // remontée
      "une/story-caq-10963544.png ",           // espace final
      "une//story-caq-10963544.png",           // segment vide
      "une/story.png",                         // trop court
      "une/story-" + "a".repeat(UNE_KEY_MAX_LENGTH) + ".png", // trop long
      "partis/2026-08-30/caq.png",             // autre famille
      "",
    ];
    for (const chemin of refuses) {
      expect(parseUne(chemin), chemin).toBeNull();
    }
  });
});

describe("parseReference (images de référence de l'artiste)", () => {
  it("accepte les noms <enjeu>_generic<n>.jpg", () => {
    expect(parseReference("references/economy_and_labour_generic3.jpg")).toEqual({
      name: "economy_and_labour_generic3",
      contentType: "image/jpeg",
    });
    expect(parseReference("references/rights_liberties_minorities_discrimination_generic12.jpg")?.name).toBe(
      "rights_liberties_minorities_discrimination_generic12",
    );
  });

  it("refuse le reste, et l'index n'est pas une image", () => {
    for (const chemin of [
      "references/index.json",
      "references/economy_and_labour_generic3.png",
      "references/Economy_generic3.jpg",
      "references/economy_generic.jpg",
      "references/../latest.png",
      "economy_and_labour_generic3.jpg",
      "",
    ]) {
      expect(parseReference(chemin), chemin).toBeNull();
    }
    expect(REFERENCES_INDEX).toBe("references/index.json");
  });
});

/**
 * La décision de publication est LE garde-fou économique du circuit
 * vitrine-art : elle sépare « nouvelle Une → builds + image » de « cycle sans
 * changement → rien ». Une régression ici, dans un sens, déclenche douze
 * builds et douze images facturées par jour pour rien ; dans l'autre, gèle
 * l'illustration pour toujours. D'où des tests sur la fonction pure.
 */
describe("publishDecision (vitrine-art)", () => {
  it("publie quand la Une change et que l'interrupteur maître est armé", () => {
    const d = publishDecision("s2", "s1", "true");
    expect(d.publish).toBe(true);
  });

  it("ne publie pas quand la Une n'a pas changé", () => {
    expect(publishDecision("s1", "s1", "true").publish).toBe(false);
  });

  it("ne publie pas sans identifiant de Une", () => {
    expect(publishDecision(null, "s1", "true").publish).toBe(false);
  });

  it("retient les builds en phase d'ombre (SYNC_TRIGGER_DEPLOYS ≠ true)", () => {
    expect(publishDecision("s2", "s1", "false").publish).toBe(false);
    expect(publishDecision("s2", "s1", undefined).publish).toBe(false);
  });

  it("publie la toute première illustration (aucun marqueur antérieur)", () => {
    expect(publishDecision("s1", null, "true").publish).toBe(true);
  });
});

describe("heroKey (clé d'appariement illustration ↔ Une)", () => {
  it("préfère la storyline : l'event_id change à chaque bloc de 4 h", () => {
    expect(heroKey({ storyline_id: "s1", event_id: "e9" })).toBe("s1");
  });

  it("retombe sur l'event_id quand la storyline manque", () => {
    expect(heroKey({ storyline_id: null, event_id: "e9" })).toBe("e9");
    expect(heroKey({ event_id: "e9" })).toBe("e9");
  });

  it("null quand rien n'identifie la Une", () => {
    expect(heroKey(null)).toBeNull();
    expect(heroKey({})).toBeNull();
  });
});

describe("liste blanche des fichiers d'art", () => {
  it("expose exactement les quatre fichiers du circuit", () => {
    expect(Object.keys(ART_FILES).sort()).toEqual([
      "latest.avif",
      "latest.json",
      "latest.png",
      "latest.webp",
    ]);
  });

  it("borne le téléversement au-dessus du PNG de gpt-image-1 (~1,5 Mo)", () => {
    expect(MAX_UPLOAD_BYTES).toBeGreaterThan(2 * 1024 * 1024);
  });
});

/* ───────────────────────────────────────────────────────────────────────────
   LES POCHETTES DES PARTIS — validation du chemin.

   C'est le seul contrôle entre le réseau et le bucket : `parsePochette` dit
   oui ou non, et un « oui » trop large ferait de /v1/art un dépôt de fichiers
   arbitraires. On éprouve donc autant les refus que les acceptations.
   ─────────────────────────────────────────────────────────────────────────── */
describe("parsePochette", () => {
  it("accepte les quatre formats publiés, pour chaque parti", () => {
    for (const parti of PARTY_SLUGS) {
      for (const ext of ["png", "webp", "avif", "json"]) {
        const ref = parsePochette(`partis/2026-08-30/${parti}.${ext}`);
        expect(ref).not.toBeNull();
        expect(ref).toMatchObject({ jour: "2026-08-30", parti, ext });
      }
    }
  });

  it("refuse ce qui n'est pas exactement la forme attendue", () => {
    const refuses = [
      "partis/2026-08-30/npd.png",           // parti hors liste
      "partis/2026-08-30/caq.gif",           // format non publié
      "partis/2026-8-30/caq.png",            // date non ISO
      "partis/2026-13-45/caq.png",           // date syntaxique mais inexistante
      "partis/2026-02-30/caq.png",           // 30 février
      "partis/../latest.png",                // remontée de chemin
      "partis/2026-08-30/caq.png/../../x",   // remontée déguisée
      "partis/2026-08-30/CAQ.png",           // casse
      "partis/2026-08-30/caq.png ",          // espace final
      "partis/2026-08-30//caq.png",          // segment vide
      "latest.png",                          // fichier de la Une, autre liste
      "",
    ];
    for (const chemin of refuses) {
      expect(parsePochette(chemin), chemin).toBeNull();
    }
  });

  it("borne l'index sur un horizon, pour que le listage ne grossisse pas", () => {
    // Le 30 août moins 30 jours tombe le 31 juillet : c'est cette borne que le
    // listage R2 passe en `startAfter`, ce qui évite de parcourir toute
    // l'archive à chaque appel.
    expect(borneIndex(new Date("2026-08-30T12:00:00Z"), 30)).toBe("2026-07-31");
    expect(borneIndex(new Date("2026-01-05T00:00:00Z"), 30)).toBe("2025-12-06");
  });
});

/* Le GEL DES JOURNÉES CLOSES repose entièrement sur l'ordre des octets : la
   borne doit sauter par-dessus toutes les clés du jour et s'arrêter avant la
   première du lendemain. Un « / » (0x2F) et un « 0 » (0x30) séparent les deux
   cas, ce qui est trop subtil pour être tenu pour acquis. */
describe("borneJoursPosterieurs", () => {
  const jour = "2026-08-30";
  const borne = borneJoursPosterieurs(jour);

  it("ignore les clés du jour lui-même", () => {
    for (const cle of [
      `partis/${jour}/caq.png`,
      `partis/${jour}/qs.json`,
      `partis/${jour}/pcq.avif`,
    ]) {
      expect(cle > borne, cle).toBe(false);
    }
  });

  it("ignore les jours antérieurs", () => {
    for (const cle of ["partis/2026-08-29/caq.png", "partis/2026-07-31/caq.png", "partis/2025-12-31/caq.png"]) {
      expect(cle > borne, cle).toBe(false);
    }
  });

  it("voit les jours postérieurs, y compris par-dessus un mois ou une année", () => {
    for (const cle of ["partis/2026-08-31/caq.png", "partis/2026-09-01/caq.png", "partis/2027-01-01/caq.png"]) {
      expect(cle > borne, cle).toBe(true);
    }
  });
});

/* ───────────────────────────────────────────────────────────────────────────
   LA GARDE DE JOURNÉE CLOSE, ET LE PIÈGE QU'ELLE A CACHÉ QUATRE JOURS.

   Les tests de `borneJoursPosterieurs` ci-dessus vérifient la borne sur des
   clés DATÉES uniquement. C'était l'angle mort : sous `partis/` vit aussi le
   registre du fonds, et « f » trie après tous les chiffres. La garde y lisait
   « une journée plus récente existe » et refusait toute pochette, à jamais.
   ─────────────────────────────────────────────────────────────────────────── */
describe("premierePochettePosterieure", () => {
  const jour = "2026-09-05";

  it("ne prend PAS le registre du fonds pour une journée plus récente", () => {
    // Exactement ce que le listage rapportait le 2026-09-06 : le registre seul
    // passe la borne, et rien d'autre.
    expect(premierePochettePosterieure(["partis/fonds.json"], jour)).toBeNull();
  });

  it("voit une vraie journée postérieure, registre présent ou non", () => {
    const cles = ["partis/2026-09-06/caq.json", "partis/fonds.json"];
    expect(premierePochettePosterieure(cles, jour)).toBe("partis/2026-09-06/caq.json");
  });

  it("ignore la journée elle-même et les antérieures", () => {
    const cles = ["partis/2026-09-05/caq.json", "partis/2026-09-04/pq.json", "partis/fonds.json"];
    expect(premierePochettePosterieure(cles, jour)).toBeNull();
  });

  it("ignore tout objet étranger qui viendrait à vivre sous le préfixe", () => {
    const cles = ["partis/index.json", "partis/README.md", "partis/zzz/pas-un-parti.png"];
    expect(premierePochettePosterieure(cles, jour)).toBeNull();
  });

  it("liste vide : rien ne s'oppose au téléversement", () => {
    expect(premierePochettePosterieure([], jour)).toBeNull();
  });
});

/* ───────────────────────────────────────────────────────────────────────────
   L'INVENTAIRE DES ILLUSTRATIONS GARDÉES (`une/index.json`).
   ─────────────────────────────────────────────────────────────────────────── */
describe("jourMontreal", () => {
  it("rend le jour de Montréal, pas celui d'UTC", () => {
    // 3 h 30 UTC le 5 déc. = 22 h 30 le 4 déc. à Montréal (UTC-5).
    expect(jourMontreal(new Date("2026-12-05T03:30:00Z"))).toBe("2026-12-04");
    // En été, UTC-4 : 3 h 59 UTC = 23 h 59 la veille.
    expect(jourMontreal(new Date("2026-09-05T03:59:00Z"))).toBe("2026-09-04");
    expect(jourMontreal(new Date("2026-09-05T04:00:00Z"))).toBe("2026-09-05");
  });
});

describe("inventaireUne", () => {
  const A = "story-voting-information-mailings-01a5194c";
  const B = "20260903T150000Z-evt-frechette-holds-firm-french-only-3eb9c369";
  const t = (iso: string) => new Date(iso);
  const objets = [
    { key: `une/${A}.png`, size: 1_500_000, uploaded: t("2026-10-12T16:01:00Z") },
    { key: `une/${A}.webp`, size: 200_000, uploaded: t("2026-10-12T16:01:05Z") },
    { key: `une/${A}.avif`, size: 100_000, uploaded: t("2026-10-12T16:01:06Z") },
    { key: `une/${A}.json`, size: 500, uploaded: t("2026-10-12T16:01:07Z") },
    // B : dépôt interrompu, le JSON manque.
    { key: `une/${B}.png`, size: 1_400_000, uploaded: t("2026-09-04T12:00:00Z") },
    // Rien de ceci n'est une illustration.
    { key: "une/index.json", size: 10, uploaded: t("2026-12-01T00:00:00Z") },
    { key: "une/../latest.png", size: 10, uploaded: t("2026-12-01T00:00:00Z") },
  ];

  it("regroupe par histoire, date par le JSON, la plus récente d'abord", () => {
    const { illustrations } = inventaireUne(objets);
    expect(illustrations.map((i) => i.cle)).toEqual([A, B]);
    expect(illustrations[0]).toEqual({
      cle: A,
      jour: "2026-10-12",
      depose_le: "2026-10-12T16:01:07.000Z",
      formats: { png: 1_500_000, webp: 200_000, avif: 100_000, json: 500 },
      octets: 1_800_500,
      complete: true,
    });
    expect(illustrations[1]).toMatchObject({ cle: B, jour: "2026-09-04", complete: false, octets: 1_400_000 });
  });

  it("compte le fonds entier, objets étrangers exclus", () => {
    const { fonds } = inventaireUne(objets);
    expect(fonds).toEqual({
      illustrations: 2,
      objets: 5,
      octets: 3_200_500,
      par_format: { png: 2_900_000, webp: 200_000, avif: 100_000, json: 500 },
      premier_jour: "2026-09-04",
      dernier_jour: "2026-10-12",
    });
  });

  it("rend un fonds vide sans planter", () => {
    expect(inventaireUne([]).fonds).toMatchObject({ illustrations: 0, octets: 0, premier_jour: null, dernier_jour: null });
  });
});

describe("fenetreUne", () => {
  const maintenant = new Date("2026-12-04T18:00:00Z");
  const p = (q: string) => new URLSearchParams(q);

  it("vaut les 30 derniers jours de Montréal par défaut", () => {
    expect(fenetreUne(p(""), maintenant)).toEqual({ du: "2026-11-04", au: "2026-12-04", titres: UNE_INDEX_TITRES_DEFAUT });
  });

  it("prend du, au et titres, et plafonne titres", () => {
    expect(fenetreUne(p("du=2026-09-01&au=2026-09-30&titres=0"), maintenant)).toEqual({ du: "2026-09-01", au: "2026-09-30", titres: 0 });
    expect(fenetreUne(p("du=2026-09-01&titres=100000"), maintenant)).toMatchObject({ titres: UNE_INDEX_TITRES_MAX });
  });

  it("refuse une date mal formée, absurde ou inversée, et un titres négatif", () => {
    for (const q of ["du=2026-9-1", "au=2026-13-45", "du=hier", "du=2026-12-05&au=2026-12-01", "titres=-1", "titres=2.5"]) {
      expect(fenetreUne(p(q), maintenant), q).toHaveProperty("erreur");
    }
  });
});

describe("lireMetaUne", () => {
  it("lit le JSON écrit par le build (buildMetadata)", () => {
    expect(
      lireMetaUne({
        generated_at: "2026-10-12T16:00Z",
        event_id: "x",
        storyline_id: "story-x-1",
        headline_fr: "Le budget est déposé",
        main_issue: "economy_and_labour",
        main_issue_text_fr: "Économie",
        generated_by: "build",
      }),
    ).toEqual({ titre: "Le budget est déposé", enjeu: "Économie", genere_le: "2026-10-12T16:00Z", genere_par: "build", retiree: false });
  });

  it("reconnaît une illustration retirée et tolère un JSON vide ou illisible", () => {
    expect(lireMetaUne({ illustration_retiree: true, storyline_id: "illustration-retiree" })).toMatchObject({ titre: null, retiree: true });
    expect(lireMetaUne(null)).toEqual({ titre: null, enjeu: null, genere_le: null, genere_par: null, retiree: false });
    expect(lireMetaUne({ headline_fr: 42, main_issue: "  " })).toMatchObject({ titre: null, enjeu: null });
  });
});
