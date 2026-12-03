---
name: frequentation-vitrine
description: >
  Lire la fréquentation des sites de l'équipe dans Cloudflare Web Analytics : la Vitrine
  démocratique (vitrinedemocratique.com), Prof. Datagotchi (prof-datagotchi.com), Poltext
  (poltext.org) et Radar+ (radarplus.org, depuis le 24 octobre 2026). Donne des chiffres défendables : vues et visites par jour à l'heure de
  Montréal, pages, référents, appareils, hôtes dev exclus. Couvre la vérification préalable
  que la mesure fonctionne, l'accès par la session du tableau de bord sans jeton d'API,
  l'échantillonnage, les robots, et la lecture de l'effet d'un passage dans un média
  (podcast, entrevue, télé). Utiliser dès qu'on demande combien de monde visite un de ces
  sites, des chiffres de fréquentation, d'audience, de trafic ou de visites, l'effet d'un
  podcast ou d'une annonce sur le site, le bilan du vendredi pendant la campagne, ou quand un
  chiffre de Web Analytics semble anormal (zéro, chute, pic), même si la demande ne nomme pas
  Cloudflare.
---

# Fréquentation des sites de l'équipe (Cloudflare Web Analytics)

But : répondre à « combien de monde ? » avec des chiffres qu'on peut défendre. Trois choses
faussent la lecture si on ne les traite pas : une mesure cassée qui renvoie zéro sans
prévenir, les hôtes dev comptés avec la prod, et l'échantillonnage des jours anciens. La
recette les traite dans cet ordre.

## 1. Vérifier que la mesure fonctionne, avant tout chiffre

Du 21 août au 14 septembre 2026, l'accueil de la Vitrine en prod n'a enregistré aucune vue :
une balise ajoutée dans le code doublait celle que Cloudflare injecte, et l'envoi échouait.
Le tableau de bord affichait des chiffres plausibles pour les autres pages, rien n'alertait.
D'où ce contrôle de deux minutes, sur chaque site concerné par la question.

1. **Une seule balise dans le HTML servi.**
   ```bash
   curl -sS -H 'Accept: text/html' -A 'Mozilla/5.0 Chrome/128' https://vitrinedemocratique.com/ | grep -o cloudflareinsights | wc -l
   ```
   Attendu : `1`, la balise injectée par la zone. `3` signifie une balise en double (celle du
   code apparaît deux fois, dans le HTML et dans la charge React) : mesure cassée.
2. **L'envoi aboutit dans un vrai navigateur.** Le panneau navigateur de l'app suffit, sans
   session : charger la page, attendre environ 8 s, puis `read_network_requests` avec le motif
   `cdn-cgi/rum`. Attendu : `POST https://<hôte>/cdn-cgi/rum` qui répond `204`. Une erreur
   console « blocked by CORS policy » sur `cloudflareinsights.com/cdn-cgi/rum`, ou aucun POST,
   signe une mesure cassée.
3. **Des vues récentes sur la page d'accueil** de l'hôte prod, avec le script de la section 3
   (`chemin: '/'`, derniers jours).

Si un contrôle échoue : ne publier aucun chiffre de la période touchée, le dire en tête du
compte rendu, et ouvrir une issue dans le dépôt du site. Un correctif de balise se livre en
prod comme n'importe quel code : fusionner ne suffit pas, il faut que le build prod le porte.

État constaté le 14 septembre 2026 : les trois sites envoient correctement leur mesure.
Radar+ : zone `radarplus.org` sur Cloudflare depuis le 24 octobre 2026 (Pages, compte capp) ;
la balise injectée envoie `POST https://www.radarplus.org/cdn-cgi/rum` → 204, constaté le jour
même. Aucune balise dans le code du site : un seul `cloudflareinsights` attendu. Pas de
chiffres avant le 24 octobre 2026 (le site était sur GitHub Pages, sans mesure).

**Sites liés depuis la Vitrine, sans mesure** (constaté le 3 décembre 2026) : polimetre.org
(zone Cloudflare, mais aucune balise Web Analytics dans la page) et Agora+
(ellipse.science/agora-plus, hors Cloudflare). Ce skill ne donne aucun chiffre pour eux :
le dire plutôt que d'en estimer.

## 2. Accès : la session du tableau de bord, jamais un jeton

- Les garde-fous de l'équipe interdisent à un agent de lire un fichier de secrets (`.env`,
  `.Renviron`, `.secrets/*`), y compris un jeton d'API Cloudflare. On lit donc les données
  **à travers la session Cloudflare déjà ouverte dans Chrome** par la personne qui demande
  (outils Claude in Chrome), en lecture seule. Sans session ouverte, le lui demander.
- Le panneau navigateur intégré à l'app n'a pas cette session : il sert au contrôle 1.2, pas
  au tableau de bord.
- Ouvrir `https://dash.cloudflare.com/974fa208589313b64a288dc428c924e6/web-analytics` (compte
  « capp »), attendre la fin du chargement, puis exécuter les scripts de `scripts/` avec
  `javascript_tool`. Ils appellent l'API GraphQL du tableau de bord en même origine, ce qui
  réutilise la session. Si l'extension ne répond pas à l'ouverture, relancer une fois. Fermer
  l'onglet à la fin.
- **Aucun réglage.** Exclure un hôte ou modifier un site Web Analytics reste un geste humain
  dans le tableau de bord. L'ouverture des pages de réglages est d'ailleurs bloquée pour un
  agent.

## 3. Lire les chiffres : `scripts/rum-frequentation.js`

Paramètres facultatifs, à poser dans un premier appel de `javascript_tool` :
```js
window.__freqCfg = { debut: '2026-09-07', fin: '2026-09-13', jourZoom: '2026-09-11' };
```
Clés : `debut` et `fin` (jours de Montréal, inclus ; défaut : les 14 derniers jours),
`chemin` (une seule page, ex. `'/'`), `jourZoom` (heures et référents d'un jour), `prod`
(liste des hôtes de prod), `top`. Puis passer le contenu du fichier **tel quel** à
`javascript_tool`. Le script renvoie un résumé court et range le détail dans `window.__freq`,
à relire par morceaux :
```js
JSON.stringify(window.__freq.detail['vitrinedemocratique.com'])
JSON.stringify(window.__freq.zoom)
```
Il fait deux requêtes par jour de la période : compter une vingtaine de secondes pour deux
semaines.

### Ce que les chiffres veulent dire

- **Vues** : pages chargées par un navigateur qui exécute le JavaScript. Les robots en sont
  presque tous exclus, les bloqueurs de publicité aussi : c'est une sous-estimation.
- **Visites** : vues arrivées de l'extérieur du site, par un autre domaine ou en accès direct.
  C'est le meilleur indicateur de personnes qui arrivent.
- **Échantillonnage, deux effets.** Cloudflare ne garde qu'un échantillon des jours de plus
  d'une semaine environ : valeurs estimées par paliers de 10. Et **une requête qui couvre
  plusieurs jours est échantillonnée en bloc, même pour les jours récents** : le 13 septembre
  2026, le 7 septembre donnait 25 vues interrogé seul et 40 dans une requête de 25 jours. Le
  script interroge donc jour par jour et marque d'un `~` les jours estimés. Ne pas lire un
  écart de 10 ou 20 vues sur un jour estimé, et ne jamais comparer des chiffres tirés de
  requêtes de longueurs différentes.
- **Hôtes** : la balise injectée compte tous les hôtes de la zone. `dev.vitrinedemocratique.com`
  (l'équipe au travail), `dev.prof-datagotchi.com` et `dev.radarplus.org` tombent dans les
  mêmes sites que la prod. Le script sépare la prod des autres hôtes ; ne rapporter que la
  prod. Pour Radar+, la prod répond sur `radarplus.org` et `www.radarplus.org` (les deux
  comptent) ; `data.radarplus.org` ne sert que des JSON, donc aucune vue.
- **Identifiants** : le filtre GraphQL `siteTag` n'est pas le jeton de la balise
  (`data-cf-beacon`). Filtrer sur le jeton renvoie zéro ligne, ce qui ressemble à une panne.
  Le script découvre les `siteTag` en groupant par hôte.
- **Trou connu** : Vitrine, pages de l'app dont l'accueil non comptées du 21 août 2026 au
  14 septembre 2026 à 8 h 07 ; `/methodologie/` et les pages de `/docs/` l'étaient. Aucune
  comparaison de l'accueil ne traverse cette période.
- La mesure ne distingue pas l'équipe des visiteurs sur l'hôte prod.

## 4. Borne haute : `scripts/zone-journaux.js`

Documents HTML servis par la zone (GET, statut 200), regroupés en jours de Montréal, avec la
page d'accueil à part. Tout ce qui demande une page y est : visiteurs, robots d'indexation,
sondes et vigies de l'équipe, exécuteurs GitHub. Sert à distinguer une panne de mesure d'un
vrai désert, jamais à chiffrer des visiteurs. Paramètres dans `window.__zoneCfg`
(`zone`, `hote`, `jours`), détail dans `window.__zone`.

Limites constatées en septembre 2026 : 8 jours de rétention, fenêtre d'un jour au plus par
requête (le script boucle), référents refusés sur ce forfait. Premier et dernier jour partiels.

## 5. L'effet d'un passage dans un média

1. Noter l'heure de diffusion ou de mise en ligne, sur la page de l'épisode ; sinon la demander.
2. Faire le contrôle de la section 1 **sur toute la période comparée**.
3. Comparer le jour J et les deux jours suivants aux mêmes jours de la semaine précédente,
   hôte prod, en visites.
4. Zoom horaire sur J : un saut dans les heures qui suivent la diffusion est le signal le
   plus net.
5. Référents à surveiller : `youtube.com`, `m.youtube.com`, `open.spotify.com`,
   `podcasts.apple.com`, `facebook.com`, `l.facebook.com`, `t.co`, `instagram.com`,
   `linkedin.com`. Un nom de site entendu à l'oral produit surtout des **accès directs**
   (référent vide) : c'est là que l'effet d'un podcast se voit d'abord.
6. Conclure prudemment : sur quelques dizaines de visites par jour, un écart d'une dizaine ne
   prouve rien. Écrire « compatible avec un effet » ou « pas d'effet visible », jamais une
   causalité.

## 6. Rendre compte

- En tête : la réponse (oui, non, indéterminé) et si la mesure était fiable sur la période.
- Un tableau jour, vues, visites pour l'hôte prod, jours de Montréal, jours estimés marqués.
- Les référents notables et les réserves : échantillonnage, robots et bloqueurs exclus, trous
  connus, dev exclu.
- Le détail complet dans un fichier du dossier de travail durable, pas dans le dossier
  temporaire de session, vidé au redémarrage.
- Ne pas faire circuler les chiffres (Slack, en ondes, demande de financement) sans leurs
  réserves.

## Pièges du tableau de bord et de l'extension (constatés en septembre 2026)

- **Session expirée** : l'onglet part vers `dash.cloudflare.com/login` et l'API répond « User
  session has expired ». Demander à la personne de se reconnecter dans cet onglet, puis
  relancer le script. Ne jamais saisir d'identifiants soi-même : c'est interdit, et la session
  appartient à la personne.
- `javascript_tool` coupe à 45 secondes. Le script fait deux requêtes par jour : au-delà d'une
  semaine, découper la période en deux appels. Ne pas lancer deux scripts en même temps dans
  le même onglet, ils se gênent et échouent tous les deux.

- Un script passé à `javascript_tool` est **bloqué** (« BLOCKED: Cookie/query string data »)
  s'il contient `credentials`, `cookie` ou `userAgent`. D'où un `fetch` sans option
  d'authentification (la même origine suffit) et aucune ventilation par agent utilisateur.
  Ne jamais ajouter ces mots aux scripts.
- Un `fetch` vers l'URL absolue `https://dash.cloudflare.com/api/v4/graphql` a renvoyé une
  page HTML ; le chemin relatif `/api/v4/graphql` fonctionne.
- La **sortie** est bloquée de la même façon si elle ressemble à un témoin de navigation, par
  exemple un point-virgule suivi de « x = y ». Le script a pourtant tourné : relire
  `window.__freq` par morceaux. Dans ce qu'un script renvoie, séparer par des virgules ou des
  espaces, jamais par des points-virgules.
- La sortie de `javascript_tool` est tronquée vers 2,5 Ko : les scripts renvoient un résumé et
  rangent le reste dans `window.__freq` et `window.__zone`.
