// Règles métier partagées par les fiches SAV et le pointage. Aucune dépendance au DOM.
export const HEURES_JOUR = 8;
export const MAX_LIGNES = 12;
export const arrondi = n => Math.round(n * 10000) / 10000;

export function enHeures(qte, unite = "Heure(s)") {
  const n = Number(qte);
  if (!Number.isFinite(n) || n < 0 || !["Jour(s)", "Heure(s)"].includes(unite))
    throw new Error("Quantité ou unité de temps invalide.");
  return arrondi(n * (unite === "Jour(s)" ? HEURES_JOUR : 1));
}

export function recapTemps(lignes) {
  const parTech = new Map();
  let total = 0, joursSeuls = lignes.length > 0;
  for (const ligne of lignes) {
    const nom = String(ligne.nom || "").trim().toUpperCase();
    const h = enHeures(ligne.quantite, ligne.unite);
    if (!nom || h <= 0) throw new Error("Indiquez une durée positive pour chaque technicien sélectionné.");
    if (ligne.unite !== "Jour(s)") joursSeuls = false;
    parTech.set(nom, arrondi((parTech.get(nom) ?? 0) + h));
    total = arrondi(total + h);
  }
  const texte = !total ? "0,00" : joursSeuls ? arrondi(total / HEURES_JOUR) + " J" : total + " H";
  return { total, texte, parTech };
}

export function verifierJour(lignes) {
  if (lignes.length > MAX_LIGNES) throw new Error("Maximum de 12 lignes par technicien et par jour.");
  let total = 0;
  for (const e of lignes) {
    const h = Number(e.heures);
    if (!Number.isFinite(h) || h <= 0) throw new Error("Durée manquante ou non positive. Corrigez ou retirez la ligne.");
    total += h;
  }
  if (arrondi(total) > 24) throw new Error("Le total des heures de la journée dépasse 24 h.");
  return arrondi(total);
}

// Une référence saisie manuellement peut désigner une affaire existante.
export function prochainNumero(prefixe, valeurs, compteur = 0) {
  let max = Number(compteur);
  if (!Number.isSafeInteger(max) || max < 0) throw new Error("Compteur d’affaires invalide.");
  for (const valeur of valeurs) {
    const s = String(valeur || "").trim().toUpperCase();
    if (!s.startsWith(prefixe)) continue;
    const fin = s.slice(prefixe.length);
    if (/^\d+$/.test(fin)) max = Math.max(max, Number(fin));
  }
  if (!Number.isSafeInteger(max + 1)) throw new Error("Numéro d’affaire hors limite.");
  return max + 1;
}

// Un délai informe l'utilisateur sans modifier le résultat de la promesse Firestore.
export async function attendreConfirmation(operation, signaler, delai = 4000) {
  const timer = setTimeout(signaler, delai);
  try { return await operation; }
  finally { clearTimeout(timer); }
}

export function cleStable(valeur) {
  return JSON.stringify(valeur, (_, v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return v;
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]]));
  });
}
