// Journaux de la zone Cloudflare : documents HTML servis (GET, 200), robots inclus. Borne haute, jamais
// un nombre de visiteurs. Mode d'emploi : SKILL.md, section 4. Paramètres facultatifs : window.__zoneCfg.
// Ne pas ajouter les mots bloqués par l'extension (SKILL.md, pièges).
await (async () => {
  const C = Object.assign({
    zone: 'vitrinedemocratique.com',  // nom de la zone Cloudflare
    hote: 'vitrinedemocratique.com',  // hôte servi à compter
    jours: 8                          // rétention constatée : 8 jours
  }, window.__zoneCfg || {});
  const TZ = 'America/Toronto';
  const jourMtl = t => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
  const iso = t => new Date(t).toISOString().replace('.000', '');
  const post = async q => (await fetch('/api/v4/graphql', { method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'application/json' }, body: JSON.stringify({ query: q }) })).json();
  const z = await (await fetch('/api/v4/zones?name=' + encodeURIComponent(C.zone), { headers: { 'accept': 'application/json' } })).json();
  const zoneTag = z.result && z.result[0] && z.result[0].id;
  if (!zoneTag) return JSON.stringify({ erreur: 'zone introuvable dans les comptes de la session', zone: C.zone });
  const base = `clientRequestHTTPHost:"${C.hote}", edgeResponseContentTypeName:"html", edgeResponseStatus:200, clientRequestHTTPMethodName:"GET"`;
  const maintenant = Date.now(), plusVieux = maintenant - 8 * 86400e3 + 10 * 60e3;
  const jours = {}, pages = {}, appareils = {}, pays = {}, erreurs = [];
  const ajoute = (m, k, v) => { m[k] = (m[k] || 0) + v; };
  for (let k = C.jours - 1; k >= 0; k--) {
    const d = new Date(maintenant); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - k);
    const g = Math.max(d.getTime(), plusVieux), l = Math.min(d.getTime() + 86400e3, maintenant);
    if (l <= g) continue;
    const f = extra => `filter:{datetime_geq:"${iso(g)}", datetime_lt:"${iso(l)}", ${base}${extra || ''}}`;
    const j = await post(`{ viewer { zones(filter:{zoneTag:"${zoneTag}"}) {
      h: httpRequestsAdaptiveGroups(limit:24, ${f()}, orderBy:[datetimeHour_ASC]) { count sum{visits} dimensions{ datetimeHour } }
      a: httpRequestsAdaptiveGroups(limit:24, ${f(', clientRequestPath:"/"')}, orderBy:[datetimeHour_ASC]) { count dimensions{ datetimeHour } }
      p: httpRequestsAdaptiveGroups(limit:10, ${f()}, orderBy:[count_DESC]) { count dimensions{ clientRequestPath } }
      d: httpRequestsAdaptiveGroups(limit:5, ${f()}, orderBy:[count_DESC]) { count dimensions{ clientDeviceType } }
      c: httpRequestsAdaptiveGroups(limit:8, ${f()}, orderBy:[count_DESC]) { count dimensions{ clientCountryName } }
    } } }`);
    if (j.errors) { erreurs.push(j.errors[0].message.slice(0, 160)); continue; }
    const r = j.data.viewer.zones[0];
    for (const x of r.h) { const J = jours[jourMtl(x.dimensions.datetimeHour)] = jours[jourMtl(x.dimensions.datetimeHour)] || [0, 0, 0]; J[0] += x.count; J[1] += x.sum.visits; }
    for (const x of r.a) { const J = jours[jourMtl(x.dimensions.datetimeHour)] = jours[jourMtl(x.dimensions.datetimeHour)] || [0, 0, 0]; J[2] += x.count; }
    for (const x of r.p) ajoute(pages, x.dimensions.clientRequestPath, x.count);
    for (const x of r.d) ajoute(appareils, x.dimensions.clientDeviceType, x.count);
    for (const x of r.c) ajoute(pays, x.dimensions.clientCountryName, x.count);
  }
  const top = (m, n) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}=${Math.round(v)}`).join(' ');
  const resume = { zone: C.zone, hote: C.hote,
    legende: 'pages HTML servies/visites/accueil par jour de Montréal, robots inclus, premier et dernier jour partiels',
    jours: Object.entries(jours).sort().map(([k, v]) => `${k.slice(5)}:${Math.round(v[0])}/${v[1]}/${Math.round(v[2])}`).join(' '), erreurs };
  window.__zone = { resume, pages: top(pages, 12), appareils: top(appareils, 5), pays: top(pays, 10) };
  return JSON.stringify(resume);
})();
