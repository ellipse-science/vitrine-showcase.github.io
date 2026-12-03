import { afterEach, describe, expect, it, vi } from "vitest";

// Importé depuis ./transforms, PAS depuis ./sync-athena. Ce fichier-ci est
// compilé par le tsconfig de la RACINE, qui exclut pourtant `workers/` :
// `exclude` ne filtre que les globs d'`include`, il n'empêche pas un fichier
// d'entrer dans le programme quand un fichier inclus l'importe. Passer par
// sync-athena.ts tirait donc `@neondatabase/serverless` et `aws4fetch` dans la
// compilation racine, où ils ne sont pas installés — `npm run type-check`
// cassait sur toutes les PR, et les déploiements avec.
import {
  HEADLINE_KEEP_DAYS,
  POLIMETRE_KEEP_DAYS,
  athenaWhere,
  isoDaysAgo,
  keepHeadlineRow,
  normalizeValue,
  polimetreCutoff,
  rowsUpTo,
} from "@/workers/api/src/transforms";
import { TABLES } from "@/workers/api/src/tables";
// triggerDeployHooks vit dans son propre module, sans dépendance lourde :
// l'importer ne tire ni Neon ni aws4fetch dans la compilation racine.
import { triggerDeployHooks } from "@/workers/api/src/deploy-hooks";

/**
 * Fonctions PURES du sync direct Athena -> Postgres (chaîne émancipée de
 * GitHub). Mêmes fenêtres et mêmes ancrages que fetch_data.R et que le
 * raffineur vitrine-publish : toute modification doit être répercutée des
 * trois côtés tant que plusieurs chemins coexistent.
 */
describe("sync-athena — transformations pures", () => {
  it("normalise la chaîne vide en NULL, préserve le reste", () => {
    expect(normalizeValue("")).toBeNull();
    expect(normalizeValue(null)).toBeNull();
    expect(normalizeValue("0")).toBe("0");
    expect(normalizeValue("2026-08-19")).toBe("2026-08-19");
  });

  it("fenêtre headline : 14 jours ancrés sur l'horloge, dates manquantes jetées", () => {
    const cutoff = isoDaysAgo(HEADLINE_KEEP_DAYS);
    expect(keepHeadlineRow(isoDaysAgo(1), cutoff)).toBe(true);
    expect(keepHeadlineRow(isoDaysAgo(13), cutoff)).toBe(true);
    expect(keepHeadlineRow(isoDaysAgo(15), cutoff)).toBe(false);
    expect(keepHeadlineRow(null, cutoff)).toBe(false);
  });

  it("fenêtre polimetre : ancrée sur la DONNÉE, pas sur l'horloge", () => {
    // Snapshot le plus récent vieux de 200 jours : la fenêtre gèle avec lui
    // au lieu de vider la table (le module reste visible, données périmées).
    const oldMax = isoDaysAgo(200);
    const cutoff = polimetreCutoff([oldMax, isoDaysAgo(269), null]);
    expect(cutoff).not.toBeNull();
    expect(isoDaysAgo(269) >= cutoff!).toBe(true);
    expect(isoDaysAgo(271) >= cutoff!).toBe(false);
  });

  it("fenêtre polimetre : aucune date valide = pas de coupe", () => {
    expect(polimetreCutoff([null, "n/a"])).toBeNull();
  });

  it("gel d'une série : garde les lignes jusqu'à la date incluse, heure ignorée", () => {
    const rows = [["2026-10-04"], ["2026-10-05"], ["2026-10-05 12:39"], ["2026-10-06"], [null]];
    expect(rowsUpTo(rows, 0, "2026-10-05")).toEqual([["2026-10-04"], ["2026-10-05"], ["2026-10-05 12:39"]]);
  });

  it("gel de polimetre_plus : même date dans le Worker et dans scripts/tables.json", async () => {
    const { readFileSync } = await import("node:fs");
    const filet = JSON.parse(readFileSync("scripts/tables.json", "utf-8"));
    const liste = Array.isArray(filet) ? filet : filet.tables;
    const r = liste.find((t: { name: string }) => t.name === "polimetre_plus");
    const w = TABLES.find((t) => t.name === "polimetre_plus");
    expect(r.freeze_at).toBe("2026-10-05");
    expect(w?.freeze_at).toBe(r.freeze_at);
  });

  it("WHERE poussé dans Athena : headline sur l'horloge, polimetre gelé et ancré sur la donnée", () => {
    const headline = TABLES.find((t) => t.name === "headline_events_4h")!;
    expect(athenaWhere(headline)).toBe(
      ` WHERE "date_utc" >= date_add('day', -${HEADLINE_KEEP_DAYS}, current_date)`,
    );
    const polimetre = TABLES.find((t) => t.name === "polimetre_plus")!;
    expect(athenaWhere(polimetre)).toBe(
      ` WHERE "week_end_date" <= DATE '2026-10-05'` +
        ` AND "week_end_date" >= date_add('day', -${POLIMETRE_KEEP_DAYS},` +
        ` (SELECT max("week_end_date") FROM "vitrine_datamart-polimetre_plus"` +
        ` WHERE "week_end_date" <= DATE '2026-10-05'))`,
    );
    // Sans gel, la fenêtre polimetre s'ancre sur le dernier instantané publié.
    expect(athenaWhere({ athena: "t", filter: "polimetre_plus_recent" })).toBe(
      ` WHERE "week_end_date" >= date_add('day', -${POLIMETRE_KEEP_DAYS}, (SELECT max("week_end_date") FROM "t"))`,
    );
  });

  it("WHERE poussé dans Athena : aucune clause pour les tables sans filtre, gel malformé refusé", () => {
    for (const t of TABLES.filter((t) => !t.filter && !t.freeze_at)) expect(athenaWhere(t)).toBe("");
    expect(() => athenaWhere({ athena: "t", filter: null, freeze_at: "2026-10-05'; DROP" })).toThrow(
      "freeze_at invalide",
    );
  });

  // Le compte est assené volontairement : c'est lui qui a révélé l'oubli de
  // `parties_issues_salient_shadow_day`, déclarée dans scripts/tables.json et
  // absente de la whitelist du Worker, si bien que le croisement parti × enjeu
  // n'arrivait jamais par l'API. Les pochettes affichaient alors « Aucun enjeu
  // identifié » — une affirmation sur la couverture, là où la vérité était que
  // la table n'était pas servie.
  //
  // 21 → 16 le 2026-09-03 : les cinq `*_parties_score_*` encore actives ont été
  // dépréciées. Aucun fichier de app/, components/ ou lib/ ne les lisait — le
  // module des partis tourne sur `provincial_parties_salient_shadow_*` — et les
  // laisser dans la whitelist faisait échouer la lecture du datamart PROD.
  it("whitelist embarquée : 16 tables, champs requis, filtres connus", () => {
    expect(TABLES).toHaveLength(16);
    for (const t of TABLES) {
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.athena.length).toBeGreaterThan(0);
      expect(t.cols.length).toBeGreaterThan(0);
      expect([null, "headline_events_window", "polimetre_plus_recent"]).toContain(t.filter);
    }
  });
});

/**
 * Deploy hooks — la panne de #570 (prod figée 21→25 août).
 *
 * Deux circuits déclenchent les builds à quelques minutes d'intervalle : le
 * sync Athena (cron :10) et la publication de l'illustration de la Une
 * (art.ts). Cloudflare répond 304 au second — « un déploiement est déjà en
 * file » — et l'ancienne version levait dessus. Comme `prod` est appelé en
 * premier, l'exception emportait aussi le build `dev` : plus rien ne
 * rebâtissait le site.
 */
describe("triggerDeployHooks — un hook n'en bloque pas un autre", () => {
  const env = (over: Record<string, string | undefined> = {}) =>
    ({
      DEPLOY_HOOK_PROD: "https://hook.test/prod",
      DEPLOY_HOOK_DEV: "https://hook.test/dev",
      ...over,
    }) as unknown as Parameters<typeof triggerDeployHooks>[0];

  const stubFetch = (parStatut: Record<string, number>) => {
    const appels: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      appels.push(url);
      return new Response(null, { status: parStatut[url] ?? 200 });
    });
    return appels;
  };

  afterEach(() => vi.unstubAllGlobals());

  it("304 sur prod n'est pas un échec, et dev est quand même appelé", async () => {
    const appels = stubFetch({ "https://hook.test/prod": 304 });
    await expect(triggerDeployHooks(env())).resolves.toBeUndefined();
    expect(appels).toEqual(["https://hook.test/prod", "https://hook.test/dev"]);
  });

  it("un vrai échec sur prod laisse quand même sa chance à dev, puis le signale", async () => {
    const appels = stubFetch({ "https://hook.test/prod": 500 });
    await expect(triggerDeployHooks(env())).rejects.toThrow(/prod a répondu 500/);
    expect(appels).toContain("https://hook.test/dev");
  });

  it("hook absent : les autres partent, aucune erreur", async () => {
    const appels = stubFetch({});
    await expect(
      triggerDeployHooks(env({ DEPLOY_HOOK_PROD: undefined })),
    ).resolves.toBeUndefined();
    expect(appels).toEqual(["https://hook.test/dev"]);
  });
});

/* Le 10-09 : les builds Cloudflare lancés par les hooks se figent et meurent à
 * ~36 min ; seuls les builds GitHub aboutissent. Avec son jeton, le Worker les
 * lance lui-même — et n'appelle plus les hooks. */
describe("triggerDeployHooks — avec le jeton, le Worker lance les builds GitHub", () => {
  const appels: { url: string; init?: RequestInit }[] = [];
  const stub = (statut: number) => {
    appels.length = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      appels.push({ url, init });
      return new Response(null, { status: statut });
    });
  };
  const env = {
    DEPLOY_HOOK_PROD: "https://hook.test/prod",
    DEPLOY_HOOK_DEV: "https://hook.test/dev",
    GITHUB_DISPATCH_TOKEN: "jeton-test",
  };

  afterEach(() => vi.unstubAllGlobals());

  it("lance deploy-prod sur main et deploy-dev sur develop, et plus aucun Deploy Hook", async () => {
    stub(204);
    await expect(triggerDeployHooks(env)).resolves.toBeUndefined();
    const base = "https://api.github.com/repos/ellipse-science/vitrine-showcase.github.io/actions/workflows";
    expect(appels.map((a) => a.url)).toEqual([
      `${base}/deploy-prod.yml/dispatches`,
      `${base}/deploy-dev-cloudflare.yml/dispatches`,
    ]);
    expect(appels.map((a) => JSON.parse(String(a.init?.body)).ref)).toEqual(["main", "develop"]);
    const entetes = new Headers(appels[0].init?.headers);
    expect(entetes.get("authorization")).toBe("Bearer jeton-test");
    expect(entetes.get("user-agent")).toBeTruthy();
  });

  it("GitHub refuse : les deux sont tentés, puis l'échec remonte (alerte Slack)", async () => {
    stub(401);
    await expect(triggerDeployHooks(env)).rejects.toThrow(/prod : GitHub a répondu 401.*dev : GitHub a répondu 401/);
    expect(appels).toHaveLength(2);
  });

  it("sans jeton, rien ne change : les Deploy Hooks, comme avant", async () => {
    stub(200);
    await expect(triggerDeployHooks({ ...env, GITHUB_DISPATCH_TOKEN: undefined })).resolves.toBeUndefined();
    expect(appels.map((a) => a.url)).toEqual(["https://hook.test/prod", "https://hook.test/dev"]);
  });

  it("le refus porte le détail de GitHub (ref, permission, workflow introuvable)", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response('{"message":"No ref found for: develop"}', { status: 422, statusText: "Unprocessable Entity" }),
    );
    await expect(triggerDeployHooks(env)).rejects.toThrow(/422 Unprocessable Entity — \{"message":"No ref found for: develop"\}/);
  });
});

