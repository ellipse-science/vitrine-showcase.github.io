// LA FICHE AGORA+ DE CHAQUE ÉLU·E (Jules, 1er déc. 2026) : poltext.org publie
// une page par député·e (/fr/agora-plus/deputes/<slug>/). Chaque carte du
// vestiaire y renvoie, pour le lecteur et pour le référencement de ces pages.
//
// La table relie l'identifiant de l'Assemblée nationale (`deputy_id`, le même
// des deux côtés) au slug de poltext. Le slug se calcule depuis le nom, mais
// les noms diffèrent parfois entre les deux sources (« Brigitte B. Garceau » /
// « brigitte-garceau ») et les homonymes reçoivent leur circonscription : on
// ne le recalcule donc pas ici. Relevée le 1er déc. 2026 sur les 228 fiches
// (lien vers la fiche de l'Assemblée de chaque page). Sans entrée, pas de lien.
import slugs from "./agoraPlus.json";

const SLUGS: Readonly<Record<string, string>> = slugs;

export function lienAgoraPlus(deputyId: string): string | null {
  const slug = SLUGS[deputyId];
  return slug ? `https://www.poltext.org/fr/agora-plus/deputes/${slug}/` : null;
}
