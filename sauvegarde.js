// Le chemin d’un passage fait partie de son identité. Deux dossiers peuvent partager le même ID de passage.
export const COLLECTIONS = ["pieces_sav","clients", "kits", "hypertherm", "interventions", "historique_interventions",
  "taches", "pointage", "feries", "clotures_pointage", "settings", "counters", "journal_clotures", "passages"];

export function encoder(x, Timestamp) {
  if (x instanceof Timestamp) return { __gmao_type: "timestamp", seconds: x.seconds, nanoseconds: x.nanoseconds };
  if (Array.isArray(x)) return x.map(y => encoder(y, Timestamp));
  if (x && typeof x === "object") {
    if (Object.getPrototypeOf(x) !== Object.prototype || Object.hasOwn(x, "__gmao_type"))
      throw new Error("Type non pris en charge. Export interrompu pour éviter une perte.");
    return Object.fromEntries(Object.entries(x).map(([k,v]) => [k, encoder(v, Timestamp)]));
  }
  if (typeof x === "number" && !Number.isFinite(x)) throw new Error("Nombre non exportable.");
  return x;
}

export function decoder(x, Timestamp) {
  if (Array.isArray(x)) return x.map(y => decoder(y, Timestamp));
  if (x?.__gmao_type === "timestamp") return new Timestamp(x.seconds, x.nanoseconds);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k,v]) => [k, decoder(v, Timestamp)]));
  return x;
}

export function verifierExport(exportation) {
  if (!["gmao-a2cim/67","gmao-a2cim/68"].includes(exportation.format)) throw new Error("Format attendu : GMAO V67 ou V68.");
  const chemins = new Set();
  const noms = exportation.profilsInclus ? [...COLLECTIONS, "users"] : COLLECTIONS;
  for (const nom of noms) {
    if(nom==="pieces_sav" && exportation.format==="gmao-a2cim/67" && !Object.hasOwn(exportation.collections,nom))continue;
    const docs = exportation.collections[nom];
    if (!Array.isArray(docs) || docs.length !== exportation.comptes[nom]) throw new Error("Export incomplet : " + nom);
    for (const {path, data} of docs) {
      const parts = path.split("/");
      if (!data || typeof data !== "object" || Array.isArray(data) || chemins.has(path) ||
          parts.some(v => !v || v === "." || v === "..") ||
          (nom === "passages" ? parts.length !== 4 || parts[0] !== "interventions" || parts[2] !== nom :
           parts.length !== 2 || parts[0] !== nom)) throw new Error("Document invalide ou dupliqué : " + path);
      chemins.add(path);
    }
  }
  return chemins.size;
}
