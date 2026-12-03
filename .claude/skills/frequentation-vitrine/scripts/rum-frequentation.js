// Fréquentation Cloudflare Web Analytics (balise), lecture seule. Mode d'emploi : SKILL.md, section 3.
// À passer tel quel à javascript_tool, dans un onglet ouvert sur dash.cloudflare.com, compte connecté.
// Paramètres facultatifs : window.__freqCfg. Ne rien ajouter qui soit bloqué par l'extension : certains mots,
// ou une sortie qui ressemble à un témoin de navigation (SKILL.md, pièges).
// Interroge JOUR PAR JOUR : une requête sur plusieurs jours est échantillonnée en bloc, même pour les jours récents.
await (async () => {
  const C = Object.assign({
    compte: '974fa208589313b64a288dc428c924e6',
    debut: null,      // 'AAAA-MM-JJ', jour de Montréal ; défaut : 13 jours avant fin
    fin: null,        // 'AAAA-MM-JJ', inclus ; défaut : aujourd'hui à Montréal
    prod: ['vitrinedemocratique.com', 'prof-datagotchi.com', 'www.prof-datagotchi.com', 'poltext.org', 'www.poltext.org', 'radarplus.org', 'www.radarplus.org'],
    chemin: null,     // ex. '/' pour une seule page
    jourZoom: null,   // 'AAAA-MM-JJ' : heures et référents de ce jour
    top: 10
  }, window.__freqCfg || {});
  const TZ = 'America/Toronto';
  const jourMtl = t => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
  const hMtl = t => new Date(t).toLocaleTimeString('en-CA', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' });
  const decale = (j, n) => { const d = new Date(j + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const minuitMtl = j => { for (const h of ['04', '05']) { const t = new Date(j + 'T' + h + ':00:00Z'); if (hMtl(t) === '00' && jourMtl(t) === j) return t.toISOString().replace('.000', ''); } return j + 'T04:00:00Z'; };
  const fin = C.fin || jourMtl(Date.now());
  const debut = C.debut || decale(fin, -13);
  const jours = []; for (let j = debut; j <= fin; j = decale(j, 1)) jours.push(j);
  const post = async q => (await fetch('/api/v4/graphql', { method: 'POST', headers: { 'content-type': 'application/json', 'accept': 'application/json' }, body: JSON.stringify({ query: q }) })).json();
  const acc = corps => `{ viewer { accounts(filter:{accountTag:"${C.compte}"}) { ${corps} } } }`;
  const filtre = (j, extra) => `filter:{datetime_geq:"${minuitMtl(j)}", datetime_lt:"${minuitMtl(decale(j, 1))}"${C.chemin ? `, requestPath:"${C.chemin}"` : ''}${extra || ''}}`;
  const ajoute = (m, k, c, v) => { const e = m[k] = m[k] || [0, 0]; e[0] += c; e[1] += v; };
  const top = (m, n) => Object.entries(m).sort((x, y) => y[1][0] - x[1][0]).slice(0, n).map(([k, v]) => `${k}=${Math.round(v[0])}/${v[1]}`).join(' ');
  const sites = {}, parHote = {}, cumul = {}, erreurs = [];

  for (const j of jours) {
    // 1. Volumes du jour par site et par hôte.
    const r1 = await post(acc(`h: rumPageloadEventsAdaptiveGroups(limit:1000, ${filtre(j)}, orderBy:[count_DESC]) { count sum{visits} avg{sampleInterval} dimensions{ siteTag requestHost } }`));
    if (r1.errors) { erreurs.push(`${j} : ${r1.errors[0].message.slice(0, 120)}`); continue; }
    const prodDuJour = [];
    for (const x of r1.data.viewer.accounts[0].h) {
      const h = x.dimensions.requestHost; sites[h] = x.dimensions.siteTag;
      const H = parHote[h] = parHote[h] || { vues: 0, visites: 0, jours: {} };
      H.jours[j] = [x.count, x.sum.visits, x.avg.sampleInterval]; H.vues += x.count; H.visites += x.sum.visits;
      if (C.prod.includes(h)) prodDuJour.push(h);
    }
    if (!prodDuJour.length) continue;
    // 2. Détail du jour pour les hôtes prod présents : pages, référents, appareils, pays.
    const r2 = await post(acc(prodDuJour.map((h, i) => {
      const f = filtre(j, `, requestHost:"${h}"`);
      return `p${i}: rumPageloadEventsAdaptiveGroups(limit:${C.top}, ${f}, orderBy:[count_DESC]) { count sum{visits} dimensions{ requestPath } }
        r${i}: rumPageloadEventsAdaptiveGroups(limit:${C.top}, ${f}, orderBy:[count_DESC]) { count sum{visits} dimensions{ refererHost } }
        a${i}: rumPageloadEventsAdaptiveGroups(limit:5, ${f}, orderBy:[count_DESC]) { count sum{visits} dimensions{ deviceType } }
        c${i}: rumPageloadEventsAdaptiveGroups(limit:6, ${f}, orderBy:[count_DESC]) { count sum{visits} dimensions{ countryName } }`;
    }).join('\n')));
    if (r2.errors) { erreurs.push(`${j} détail : ${r2.errors[0].message.slice(0, 120)}`); continue; }
    const a = r2.data.viewer.accounts[0];
    prodDuJour.forEach((h, i) => {
      const K = cumul[h] = cumul[h] || { pages: {}, referents: {}, appareils: {}, pays: {} };
      for (const x of a['p' + i]) ajoute(K.pages, String(x.dimensions.requestPath).split('?')[0], x.count, x.sum.visits);
      for (const x of a['r' + i]) ajoute(K.referents, x.dimensions.refererHost || '(direct)', x.count, x.sum.visits);
      for (const x of a['a' + i]) ajoute(K.appareils, x.dimensions.deviceType, x.count, x.sum.visits);
      for (const x of a['c' + i]) ajoute(K.pays, x.dimensions.countryName, x.count, x.sum.visits);
    });
  }

  const resume = { periode: `${debut} au ${fin}`, fuseau: 'Montréal', chemin: C.chemin || 'toutes les pages',
    legende: 'vues/visites par jour, ~ : jour estimé par échantillonnage', prod: {}, autresHotes: {},
    sansDonnees: C.prod.filter(h => !parHote[h]), erreurs };
  for (const [h, H] of Object.entries(parHote)) {
    if (!C.prod.includes(h)) { resume.autresHotes[h] = `${Math.round(H.vues)}/${H.visites}`; continue; }
    resume.prod[h] = { site: String(sites[h]).slice(0, 6), total: `${Math.round(H.vues)}/${H.visites}`,
      jours: jours.map(j => { const J = H.jours[j] || [0, 0, 1]; return `${j.slice(5)}:${Math.round(J[0])}/${J[1]}${J[2] > 1.5 ? '~' : ''}`; }).join(' ') };
  }
  const detail = Object.fromEntries(Object.entries(cumul).map(([h, K]) => [h, { pages: top(K.pages, C.top), referents: top(K.referents, C.top), appareils: top(K.appareils, 5), pays: top(K.pays, 6) }]));

  // 3. Zoom sur un jour : heures de Montréal et référents.
  let zoom = null;
  if (C.jourZoom) {
    zoom = {};
    for (const h of Object.keys(resume.prod)) {
      const f = filtre(C.jourZoom, `, requestHost:"${h}"`);
      const r = await post(acc(`heures: rumPageloadEventsAdaptiveGroups(limit:48, ${f}, orderBy:[datetimeHour_ASC]) { count sum{visits} dimensions{ datetimeHour } }
        refs: rumPageloadEventsAdaptiveGroups(limit:${C.top}, ${f}, orderBy:[count_DESC]) { count sum{visits} dimensions{ refererHost } }`));
      if (r.errors) { zoom[h] = { erreur: r.errors[0].message.slice(0, 160) }; continue; }
      const a = r.data.viewer.accounts[0];
      zoom[h] = { heures: a.heures.map(x => `${hMtl(x.dimensions.datetimeHour)}h:${Math.round(x.count)}/${x.sum.visits}`).join(' '),
        referents: a.refs.map(x => `${x.dimensions.refererHost || '(direct)'}=${Math.round(x.count)}/${x.sum.visits}`).join(' ') };
    }
  }
  window.__freq = { resume, detail, zoom, sites };
  return JSON.stringify(resume);
})();
