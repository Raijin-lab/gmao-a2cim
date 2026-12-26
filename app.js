// =====================================================================
// GMAO pro A2CIM - app.js (version sécurisée)
// Prérequis : firebase-init.js, firestore.rules, nouveau #lockScreen dans index.html
// =====================================================================
import {
  getDocFromServer, getDocsFromServer, startAfter, documentId, collectionGroup, Timestamp, waitForPendingWrites,
  collection, addDoc, setDoc, getDoc, deleteDoc, updateDoc, doc, onSnapshot, query, orderBy,
  serverTimestamp, arrayUnion, arrayRemove, writeBatch, limit, where, getDocs, runTransaction
} from "https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js";
import { COLLECTIONS, encoder, verifierExport } from "./sauvegarde.js";
import { HEURES_JOUR, MAX_LIGNES, enHeures, recapTemps, verifierJour, prochainNumero, attendreConfirmation, cleStable } from "./metier.js";
import { db, authReady, logout } from "./firebase-init.js";

// ---------------------------------------------------------------------
// UTILITAIRES
// ---------------------------------------------------------------------
const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#039;");
const $ = (id) => document.getElementById(id);
const p2 = (n) => String(n).padStart(2, "0");
const localDateStr = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const parseLocal = (s) => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const recurrenceId = (...parts) => parts.join("__").replace(/[^\w-]/g, "_");
// Les anciens pointages et passages gardent leur clé pour ne pas dédoubler une journée.
const ancienNomTech = "O. LAFNISHA", nomCorrigeTech = "O.LAFNICHA";
const nomEquipe = n => typeof n === "string" && /^O\.\s*LAFNI(?:SH|CH)A$/i.test(n.trim()) ? nomCorrigeTech : n;
const affectationEquipe = s => typeof s === "string" ? s.split(",").map(n => nomEquipe(n.trim())).join(", ") : s;
const idJourTech = (date, tech) => recurrenceId(date, nomEquipe(tech) === nomCorrigeTech ? ancienNomTech : tech);
const nomJour = (snap, tech) => snap.data()?.tech === ancienNomTech && tech === nomCorrigeTech ? ancienNomTech : tech;
const passageEquipe = p => ({...p, tech:nomEquipe(p.tech)});
const lignesEquipe = lignes => lignes?.map(t => ({...t,nom:nomEquipe(t.nom)}));
const kitKey = (c, m) => `${c}||${m}`;
const formatChantierLabel = (client, detail, affaire) => { const base = detail ? `${client} · ${detail}` : client; return affaire ? `${base} [Aff. ${affaire}]` : base; };
async function allocateAutoAffaire(dateStr) {
  if (!navigator.onLine) throw new Error("Connexion requise pour réserver un numéro automatique. Réessayez en ligne ou renseignez une affaire existante.");
  const d = dateStr ? parseLocal(dateStr) : new Date();
  if (!Number.isFinite(d.getTime())) throw new Error("Date d’intervention invalide.");
  const yymm = String(d.getFullYear()).slice(-2) + p2(d.getMonth() + 1);
  const prefix = "AFF-" + yymm + "-";
  // Inclut les références antérieures à la création du compteur et les saisies manuelles.
  const refs = async (nom, champ) => {
    const result = await getDocsFromServer(query(collection(db, nom), where(champ, ">=", prefix), where(champ, "<", prefix + ":")));
    return result.docs.map(x => x.data()[champ]);
  };
  const [inter, fiches] = await Promise.all([refs("interventions", "affaire"), refs("historique_interventions", "numero_affaire")]);
  const cRef = doc(db, "counters", "affaires_" + yymm);
  const seq = await runTransaction(db, async tx => {
    const snap = await tx.get(cRef);
    const next = prochainNumero(prefix, [...inter, ...fiches], snap.exists() ? snap.data().seq : 0);
    tx.set(cRef, { seq: next, maj: serverTimestamp() }, { merge: true });
    return next;
  });
  return prefix + String(seq).padStart(3, "0");
}
const SPINNER = '<i class="fa-solid fa-spinner fa-spin mr-2"></i>';

function addMonths(d, n) {
  const r = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(d.getDate(), last));
  return r;
}

function toast(msg, type = "info") {
  const el = document.createElement("div");
  const color = type === "error" ? "bg-red-600" : type === "success" ? "bg-green-600" : "bg-slate-800";
  el.className = `fixed top-4 left-1/2 -translate-x-1/2 z-[100] px-4 py-3 rounded-xl shadow-lg text-sm font-bold text-white max-w-[90vw] ${color}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}
const onListenError = (label) => (err) => {
  console.error(label, err);
  toast(`Synchronisation impossible (${label}) : ${err.code || err.message}`, "error");
};
window.addEventListener("offline", () => toast("Hors ligne. Certaines opérations nécessitent une connexion. Attendez la confirmation de chaque enregistrement."));
window.addEventListener("online", () => toast("Connexion rétablie.", "success"));

// ---------------------------------------------------------------------
// PWA : service worker + installation
// Placé AVANT la connexion : le "await authReady" plus bas suspend l'exécution du reste du fichier.
// ---------------------------------------------------------------------
if ("serviceWorker" in navigator) {
  const registerSW = () => navigator.serviceWorker.register("./sw.js").catch((err) => console.error("Erreur SW", err));
  if (document.readyState === "complete") registerSW(); else window.addEventListener("load", registerSW);
}
let deferredInstall = null;
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function refreshInstallUI() {
  const hide = isStandalone();   // déjà installée : on masque les boutons d'installation
  document.querySelectorAll("[data-install]").forEach((el) => el.classList.toggle("hidden", hide));
}
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; refreshInstallUI(); });
window.addEventListener("appinstalled", () => { deferredInstall = null; toast("Application installée.", "success"); refreshInstallUI(); });
document.addEventListener("click", async (e) => {
  if (!e.target.closest("[data-install]")) return;
  if (deferredInstall) {
    deferredInstall.prompt();
    try { await deferredInstall.userChoice; } catch (_) { /* ignoré */ }
    deferredInstall = null;
    return;
  }
  if (isIOS) alert("Sur iPhone / iPad :\n1. Ouvrez ce site dans Safari.\n2. Touchez le bouton Partager (carré avec une flèche).\n3. Choisissez « Sur l'écran d'accueil ».");
  else alert("Sur Android :\n1. Ouvrez ce site dans Chrome (pas dans WhatsApp ou Facebook).\n2. Menu ⋮ en haut à droite.\n3. « Installer l'application » (ou « Ajouter à l'écran d'accueil »).\n\nSi l'option n'apparaît pas : fermez complètement le navigateur et rouvrez le site une fois.");
});
refreshInstallUI();

// ---------------------------------------------------------------------
// AUTHENTIFICATION & RÔLE
// ---------------------------------------------------------------------
const currentUser = await authReady;
let pro68=null;
// getDoc utilise le cache persistant Firestore quand le réseau est indisponible.
async function profilActif() {
  try {
    const snap = await getDoc(doc(db, "users", currentUser.uid));
    const profil = snap.data();
    // Vérifier le rôle avant de charger une collection, y compris depuis le cache local.
    if (!profil || !["admin", "tech"].includes(profil.role)) {
      alert(profil?.role === "client"
        ? "L’espace client est temporairement suspendu. Contactez le service après-vente A2CIM."
        : "Profil absent ou incomplet. Contactez l’administrateur.");
      await logout();
      throw new Error("Profil non valide");
    }
    return profil;
  } catch (err) {
    if (err.message !== "Profil non valide") alert("Profil indisponible. Reconnectez-vous au réseau puis rechargez la page.");
    throw err;
  }
}
const profil = await profilActif();
const userRole = profil.role;
const isAdmin = userRole === "admin", isClient = userRole === "client", isStaff = isAdmin || userRole === "tech";
// La fonction de direction complète le rôle admin des versions précédentes.
const isDirecteur = isAdmin && profil.fonction === "directeur";
const titreInterne = isDirecteur ? "Directeur général" : "Responsable SAV";
let myTech = String(profil.nom || "");
const myClientName = String(profil.nom_client || "").trim();

// Journal interne. Le rédacteur est le compte authentifié, jamais le nom saisi dans les heures.
const auteurSav = String(profil.nom || currentUser.email || currentUser.uid);
const acteurSav = () => ({uid:currentUser.uid,nom:auteurSav,le:serverTimestamp()});
const peutCorrigerSav = h => !!h && (isAdmin || (isStaff && !!h.uid && h.uid===currentUser.uid));
const auteurFicheSav = h => h.redacteur_nom || h.email || h.uid || "Compte non renseigné";
const dateActionSav = v => {
  const t=v?.seconds!=null?new Date(v.seconds*1000):new Date(v||'');
  return Number.isFinite(t.getTime())?t.toLocaleString('fr-FR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
};
const ligneActionSav = (label,nom,date)=>'<div class="trace-line"><b>'+esc(label)+'</b><span>'+esc(nom||'Non renseigné')+'</span><small>'+esc(dateActionSav(date))+'</small></div>';
const champsSav={numero_fisav:"N° FISAV",numero_affaire:"N° d’affaire",reference_intervention:"Référence",date_intervention:"Date de visite",date_tirage:"Tirage",date_validite:"Validité",client:"Client",machine:"Machine",forfait_ref:"Forfait",forfait_nom:"Libellé",forfait_diag:"Diagnostic",diagnostic:"Diagnostic",type_fiche:"Type",travaux_realises:"Travaux",techniciens_intervenants:"Équipe et heures",total_temps:"Durée",total_heures:"Durée",nb_deplacements:"Déplacements",kilometrage:"Kilométrage",pieces68:"Pièces jointes",photos68:"Photos",medias:"Photos ou signature"};
function resumeTraceSav(h){
  if(!isStaff)return '';
  const c=h.clotureSav;
  const tags=['Rédigée par '+esc(auteurFicheSav(h))];
  if(c)tags.push('Clôturée par '+esc(c.nom));
  else if(h.interventions_ids?.some(id=>archivedInterventions.some(x=>x.id===id)))tags.push('Clôture non renseignée');
  const mod=h.modifie_par?'<span class="trace-changed">Modifiée par '+esc(h.modifie_nom||h.modifie_par)+' · '+esc(dateActionSav(h.modifie_le))+'</span>':'';
  return '<div class="trace-brief"><span>'+tags.join(' · ')+'</span>'+mod+'</div>';
}
function suiviSav(h){
  if(!isStaff||!h)return '';
  const liees=(h.interventions_ids||[]).map(id=>[...allInterventions,...archivedInterventions].find(x=>x.id===id)).filter(Boolean);
  const noms=[...new Set(liees.map(x=>x.technicien).filter(Boolean))].join(' / ');
  const fin=liees.filter(x=>x.finSav).map(x=>ligneActionSav('Intervention terminée · '+x.machine,x.finSav.nom,x.finSav.le)).join('');
  const c=h.clotureSav;
  const corr=(Array.isArray(h.revisions)?h.revisions:[]).map(v=>{
    const champs=[...new Set((v.champs||Object.keys(v.avant||{})).map(k=>champsSav[k]).filter(Boolean))];
    return ligneActionSav('Correction',v.nom||v.par,v.date)+(champs.length?'<p class="trace-fields">'+esc(champs.join(' · '))+'</p>':'');
  }).join('');
  return '<div class="trace-details"><h3>'+esc(h.numero_fisav)+' · '+esc(h.client)+'</h3><p>'+esc(h.machine)+'</p>'+
    (noms?ligneActionSav('Affectation',noms):'')+fin+ligneActionSav('Fiche rédigée',auteurFicheSav(h),h.timestamp_creation)+
    (c?ligneActionSav('Fiche clôturée',c.nom,c.le):'<p class="trace-fields">'+(liees.some(x=>x.statut==='Archivé')?'Ancienne fiche · compte de clôture non enregistré.':'Aucune clôture enregistrée.')+'</p>')+
    (corr||(h.modifie_par?ligneActionSav('Dernière correction',h.modifie_nom||h.modifie_par,h.modifie_le):''))+'</div>';
}
function cloturableSav(h){
  if(!isStaff||h.clotureSav)return false;
  if(!h.interventions_ids?.length)return h.natureSav==="libre";
  return h.interventions_ids.every(id=>allInterventions.some(x=>x.id===id&&(x.statut==='Terminé'||x.multiJours)));
}
function cloreDepuisHistorique(h){
  if(!h||!cloturableSav(h))return toast("Vérifiez l’état des interventions liées.","info");
  if(h.natureSav==="libre"&&!h.interventions_ids?.length){
    if(!confirm("Clôturer la fiche "+h.numero_fisav+" avec le compte "+auteurSav+" ?"))return;
    return confirmer(runTransaction(db,async tx=>{
      const ref=doc(db,"historique_interventions",h.id),snap=await tx.get(ref),d=snap.data();
      if(!d||d.clotureSav||d.natureSav!=="libre"||d.interventions_ids?.length)throw Error("Fiche indisponible ou déjà clôturée.");
      tx.update(ref,{clotureSav:acteurSav()});
    })).then(()=>toast("Fiche clôturée par "+auteurSav+".","success"));
  }
  return archivePending(h.interventions_ids,h.id,true);
}

const CLIENT_VIEWS = ["dashboard", "planning", "parc", "historique"];

function applyRoleUI() {
  if (!isAdmin) {
    document.querySelectorAll('[data-act="zone-new"],#addInterventionBtn,#btnSubmit,#btnDeleteEvent').forEach(b=>{b.hidden=true;b.disabled=true;b.classList.add("hidden")});
    ["formAddClient", "formAddHypertherm"].forEach((id) => { const f = $(id); if (f && f.parentElement) f.parentElement.classList.add("hidden"); });
    const ptAdminActions = document.querySelectorAll('[data-act="pt-holiday-btn"], [data-act="pt-sync"], [data-act="pt-compta"], [data-act="pt-unlock"], [data-act="pt-fill-atelier"]');
    ptAdminActions.forEach((el) => el.classList.add("hidden"));
  }
  if (isClient) {
    document.querySelectorAll(".nav-link").forEach((l) => {
      if (!CLIENT_VIEWS.includes(l.getAttribute("data-view"))) l.classList.add("hidden");
    });
    ["addInterventionBtn", "calendarClientFilter", "historiqueClient"].forEach((id) => { const el = $(id); if (el) el.classList.add("hidden"); });
    if ($("dashTitle")) $("dashTitle").textContent = `Espace Client — ${myClientName}`;
    if ($("dashSub")) $("dashSub").textContent = "Suivi en temps réel de votre parc machines, planning préventif et fiches SAV.";
  }
  const aside = document.querySelector("aside");
  const mainSettings = isAdmin ? '<button data-act="admin-settings" title="Paramètres"><svg class="i-sav" aria-hidden="true"><use href="#sav-SlidersHorizontal"></use></svg><span>Paramètres</span></button>':'';
  if(aside)aside.insertAdjacentHTML('beforeend','<div class="sv-sidefoot">'+mainSettings+'<button data-install title="Installer l’application"><svg class="i-sav" aria-hidden="true"><use href="#sav-ArrowUpRight"></use></svg><span>Installer l’application</span></button><button data-act="logout" title="Déconnexion"><svg class="i-sav" aria-hidden="true"><use href="#sav-LogOut"></use></svg><span>Déconnexion</span></button></div>');
  const mobileHeader = document.querySelector("div.flex-1 > header");
  if (mobileHeader) mobileHeader.insertAdjacentHTML("beforeend", `<div class="flex items-center gap-4"><button data-install class="text-amber-300 text-sm" title="Installer l'application"><i class="fa-solid fa-download"></i></button><button data-act="logout" class="text-blue-200 text-sm"><i class="fa-solid fa-right-from-bracket"></i></button></div>`);
}
applyRoleUI();
refreshInstallUI();

// ---------------------------------------------------------------------
// ÉTAT GLOBAL
// ---------------------------------------------------------------------
let allInterventions = [];
let knownIds = new Set();
let clientsCache = [];
let parcClientsDB = {};
let kitsDB = {};
let hyperthermDB = [];
let groupedInterventionsGlobal = {};
let tempKitPieces = [];
let fullCalendarInstance = null;
let currentClientFilter = "ALL";
let currentTypeFilter = "ALL";
let historiqueDB = [];
let historiqueFilter = "";
let historiqueType = "ALL";
let historiqueMonth = "";
let historiqueClient = "";
let archivedInterventions = [];
let estEtapeSav=false;
let currentFicheId = null;   // non nul = on modifie une fiche déjà enregistrée
window.__pendingArchive = [];
const confirmer = operation => attendreConfirmation(operation, () =>
  toast("En attente de confirmation du serveur. Gardez cet onglet ouvert et vérifiez la connexion.", "info"));
// ---------------------------------------------------------------------
// ÉCRITURES SÛRES (anti-doublons)
// ---------------------------------------------------------------------
function isDuplicate(c, m, d, t) {
  return allInterventions.some((i) => i.client === c && i.machine === m && i.date === d && i.type === t && i.statut === "Planifié");
}

async function createIntervention(data) {
  if(!isAdmin)throw Error("Seul un responsable peut créer une intervention.");
  const id = recurrenceId(data.client, data.machine, data.date, data.type);
  if (knownIds.has(id) || isDuplicate(data.client, data.machine, data.date, data.type)) return false;
  const ref = doc(db, "interventions", id);
  if (navigator.onLine) {
    const cree = await runTransaction(db, async tx => {
      if ((await tx.get(ref)).exists()) return false;
      tx.set(ref, { ...data, timestamp: serverTimestamp() });
      return true;
    });
    if (!cree) return false;
  } else {
    await confirmer(setDoc(ref, { ...data, timestamp: serverTimestamp() }));
  }
  knownIds.add(id);
  return true;
}

async function upsertKit(client, machine, pieces) {
  const existing = kitsDB[kitKey(client, machine)];
  if (existing) await updateDoc(doc(db, "kits", existing.id), { pieces });
  else await addDoc(collection(db, "kits"), { client, machine, pieces });
}

// ---------------------------------------------------------------------
// KITS (NOMENCLATURE)
// ---------------------------------------------------------------------
if (isStaff) {
  onSnapshot(query(collection(db, "kits")), (snapshot) => {
    kitsDB = {};
    snapshot.forEach((d) => { const x = d.data(); kitsDB[kitKey(x.client, x.machine)] = { id: d.id, pieces: x.pieces || [] }; });
    renderParc();
  pro68?.scan();
  }, onListenError("kits"));
}

window.ouvrirModalKit = function (client, machine) {
  $("kitModalMachineName").textContent = `${client} | ${machine}`;
  $("currentKitClient").value = client;
  $("currentKitMachine").value = machine;
  const existing = kitsDB[kitKey(client, machine)];
  tempKitPieces = existing ? [...existing.pieces] : [];
  afficherPiecesKitTemp();
  $("kitModal").classList.remove("hidden"); $("kitModal").classList.add("flex");
};
window.fermerKitModal = function () { $("kitModal").classList.add("hidden"); $("kitModal").classList.remove("flex"); };

window.ajouterPieceAuKitTemp = function () {
  const ref = $("kitNewRef").value.trim() || "N/A";
  const nom = $("kitNewNom").value.trim();
  const qte = parseInt($("qtePieceKit").value, 10);
  if (!nom || !(qte >= 1)) return toast("Saisissez au moins la désignation et une quantité valide.", "error");
  const idx = tempKitPieces.findIndex((p) => p.ref === ref && p.nom === nom);
  if (idx >= 0) tempKitPieces[idx].qte = qte; else tempKitPieces.push({ ref, nom, qte });
  $("kitNewRef").value = ""; $("kitNewNom").value = ""; $("qtePieceKit").value = "1";
  afficherPiecesKitTemp();
};

function afficherPiecesKitTemp() {
  const ul = $("listePiecesKitTemp");
  if (tempKitPieces.length === 0) { ul.innerHTML = '<li class="text-sm text-slate-400 italic text-center py-2">Aucune pièce associée.</li>'; return; }
  ul.innerHTML = tempKitPieces.map((p) =>
    `<li class="flex justify-between items-center bg-slate-50 border border-slate-100 p-2 rounded text-sm"><span><strong>${esc(p.qte)}x</strong> [${esc(p.ref)}] ${esc(p.nom)}</span><button data-act="del-piece" data-ref="${esc(p.ref)}" data-nom="${esc(p.nom)}" class="text-red-500 hover:text-red-700"><i class="fa-solid fa-xmark"></i></button></li>`
  ).join("");
}

window.sauvegarderKitFinal = async function () {
  try {
    await upsertKit($("currentKitClient").value, $("currentKitMachine").value, tempKitPieces);
    toast("Nomenclature enregistrée.", "success");
    fermerKitModal();
  } catch (err) { console.error(err); toast("Enregistrement refusé : " + (err.code || err.message), "error"); }
};

// ---------------------------------------------------------------------
// PARC CLIENTS
// ---------------------------------------------------------------------
const clientsQuery = isClient ? query(collection(db, "clients"), where("nom", "==", myClientName)) : query(collection(db, "clients"), orderBy("nom", "asc"));
onSnapshot(clientsQuery, (snapshot) => {
  clientsCache = []; parcClientsDB = {};
  snapshot.forEach((d) => {
    const x = d.data();
    const entry = { id: d.id, nom: x.nom, machines: Array.isArray(x.machines) ? x.machines : [], machinesInfo: Array.isArray(x.machinesInfo) ? x.machinesInfo : [] };
    clientsCache.push(entry);
    parcClientsDB[x.nom] = { id: d.id, machines: entry.machines };
  });
  renderClientSelects();
  renderParc();
  pro68?.scan();
}, onListenError("clients"));

function renderClientSelects() {
  const formSel = $("formClient"), htSel = $("htClient"), calSel = $("calendarClientFilter");
  const prevForm = formSel ? formSel.value : "";
  const opts = clientsCache.map((c) => `<option value="${esc(c.nom)}">${esc(c.nom)}</option>`).join("");
  if (formSel) { formSel.innerHTML = '<option value="" disabled selected>Sélectionner...</option>' + opts; if (parcClientsDB[prevForm]) formSel.value = prevForm; }
  if (htSel) htSel.innerHTML = '<option value="" disabled selected>Client...</option>' + opts;
  if (calSel) { calSel.innerHTML = '<option value="ALL">Tous les clients</option>' + opts; calSel.value = parcClientsDB[currentClientFilter] ? currentClientFilter : "ALL"; }
}

function renderParc() {
  const container = $("parc-container"); if (!container) return;
  if (isClient) {
    container.className = "grid grid-cols-1 gap-6";
  } else {
    container.className = "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6";
  }
  container.innerHTML = clientsCache.map((cl) => {
    const machinesHTML = cl.machines.length === 0
      ? '<p class="text-xs text-slate-400 italic mb-2">Aucune machine.</p>'
      : cl.machines.map((m) => {
          const kit = kitsDB[kitKey(cl.nom, m)];
          const info = cl.machinesInfo.find((i) => i.label === m);
          const serieHTML = info && info.serie ? `<span class="block text-[10px] text-slate-400 font-normal">S/N ${esc(info.serie)}</span>` : "";
          const iconColor = kit && kit.pieces.length > 0 ? "text-brand-500" : "text-slate-300";
          const delBtn = isAdmin ? `<button data-act="edit-machine" data-id="${esc(cl.id)}" data-machine="${esc(m)}" class="text-slate-300 hover:text-brand-500 px-1"><i class="fa-solid fa-pen"></i></button><button data-act="del-machine" data-id="${esc(cl.id)}" data-machine="${esc(m)}" class="text-slate-300 hover:text-red-500 px-1"><i class="fa-solid fa-xmark"></i></button>` : "";
          const qrButton = '<button class="a-btn" data-p="machine" data-c="'+esc(cl.id)+'" data-m="'+esc(m)+'" aria-label="QR et historique"><i class="fa-solid fa-qrcode"></i> QR</button>';
          const kitBtn = isStaff ? `<button data-act="kit" data-client="${esc(cl.nom)}" data-machine="${esc(m)}" class="px-2 py-1 bg-white border border-slate-200 rounded hover:bg-slate-100"><i class="fa-solid fa-boxes-stacked ${iconColor}"></i></button>` : "";
          const itemCls = isClient
            ? "flex items-center justify-between bg-slate-50 px-4 py-3 rounded-xl border border-slate-200/80 shadow-sm"
            : "flex items-center justify-between bg-slate-50 px-3 py-2 rounded-lg mb-2 border border-slate-100";
          return `<div class="${itemCls}"><span class="text-sm text-slate-700 font-medium truncate flex-1"><i class="fa-solid fa-microchip text-brand-500 mr-2"></i>${esc(m)}${serieHTML}</span><div class="flex items-center space-x-2 shrink-0">${qrButton}${kitBtn}${delBtn}</div></div>`;
        }).join("");
    const delClient = isAdmin ? `<button data-act="del-client" data-id="${esc(cl.id)}" class="absolute top-4 right-4 text-slate-300 hover:text-red-500"><i class="fa-solid fa-trash-can"></i></button>` : "";
    const addForm = isAdmin ? `<form data-machine-form="${esc(cl.id)}" class="mt-auto space-y-2 border-t border-slate-100 pt-3"><input type="text" name="type" placeholder="Type (ex : HPR 260)" required class="w-full px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand-500"><div class="flex gap-2"><input type="text" name="repere" placeholder="Repère (ex : Atelier A)" class="flex-1 min-w-0 px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand-500"><input type="text" name="serie" placeholder="N° série" class="w-1/3 min-w-0 px-3 py-1.5 text-sm border rounded-lg focus:ring-2 focus:ring-brand-500"></div><button type="submit" class="w-full bg-slate-800 text-white py-1.5 rounded-lg text-sm hover:bg-slate-700"><i class="fa-solid fa-plus mr-1"></i> Ajouter la machine</button></form>` : "";
    const listWrapCls = isClient
      ? "grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[calc(100vh-230px)] overflow-y-auto custom-scroll pr-2"
      : "mb-4 max-h-[200px] overflow-y-auto custom-scroll pr-2";
    const countBadge = isClient ? `<span class="ml-auto text-xs font-bold px-3 py-1 rounded-full bg-white text-brand-800 border border-brand-200">${cl.machines.length} machine(s)</span>` : "";
    return `<div class="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-hidden flex flex-col relative h-full">${delClient}<div class="p-5 border-b border-slate-100 bg-brand-50 flex items-center gap-2"><h3 class="text-lg font-bold text-brand-900"><i class="fa-solid fa-building mr-2 text-brand-500"></i>${esc(cl.nom)}</h3>${countBadge}</div><div class="p-5 flex-1 flex flex-col"><div class="${listWrapCls}">${machinesHTML}</div>${addForm}</div></div>`;
  }).join("");
}

function syncMachinesDropdown(clientSelectId, machineSelectId, allowAll) {
  const cs = $(clientSelectId), ms = $(machineSelectId);
  if (!cs || !ms) return;
  cs.addEventListener("change", (e) => {
    const nom = e.target.value;
    let html = '<option value="" disabled selected>Machine...</option>';
    if (parcClientsDB[nom]) {
      const list = parcClientsDB[nom].machines;
      if (allowAll && list.length > 0) html += `<option value="TOUTES_LES_MACHINES" class="font-bold text-brand-600">🌟 Toutes les machines (${list.length})</option>`;
      html += list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join("");
    }
    ms.innerHTML = html;
  });
}
syncMachinesDropdown("formClient", "formMachine", true);
syncMachinesDropdown("htClient", "htMachine", false);

async function safe(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg, "success"); }
  catch (err) { console.error(err); toast("Action refusée ou échouée : " + (err.code || err.message), "error"); }
}
// Nom affiché d'une machine = Type · Repère (ou N° de série si pas de repère). Unique par client.
function machineLabel({ type, repere, serie }) {
  return [type, repere || (serie ? `S/N ${serie}` : "")].filter(Boolean).join(" · ");
}
const DUP_MSG = (label) => `« ${label} » existe déjà chez ce client. Ajoutez un repère (ex : Atelier A, Ligne 2) ou un N° de série pour les distinguer.`;

async function ajouterMachineParc(docId, data) {
  if(!isAdmin)return;
  const cl = clientsCache.find((c) => c.id === docId); if (!cl) return false;
  const info = { type: data.type.trim(), repere: data.repere.trim(), serie: data.serie.trim() };
  if (!info.type) { toast("Le type de machine est obligatoire.", "error"); return false; }
  info.label = machineLabel(info);
  if (cl.machines.some((m) => m.toLowerCase() === info.label.toLowerCase())) { toast(DUP_MSG(info.label), "error"); return false; }
  try {
    await updateDoc(doc(db, "clients", docId), { machines: arrayUnion(info.label), machinesInfo: arrayUnion(info) });
    toast("Machine ajoutée.", "success");
    return true;
  } catch (err) { console.error(err); toast("Action refusée ou échouée : " + (err.code || err.message), "error"); return false; }
}

const supprimerMachineParc = (docId, nom) => {
  if (!confirm(`Supprimer la machine "${nom}" ?`)) return;
  const cl = clientsCache.find((c) => c.id === docId);
  const info = cl && cl.machinesInfo.find((i) => i.label === nom);
  const upd = { machines: arrayRemove(nom) };
  if (info) upd.machinesInfo = arrayRemove(info);
  return safe(() => updateDoc(doc(db, "clients", docId), upd));
};

// Renommer / compléter une machine : met à jour aussi nomenclatures, interventions et suivi Hypertherm.
// L'historique des fiches déjà imprimées n'est volontairement pas modifié.
async function renameMachine(docId, oldLabel, data) {
  if(!isAdmin)return;
  const cl = clientsCache.find((c) => c.id === docId); if (!cl) return false;
  if (!navigator.onLine) { toast("Connexion requise pour modifier une machine.", "error"); return false; }
  const info = { type: data.type.trim(), repere: data.repere.trim(), serie: data.serie.trim() };
  if (!info.type) { toast("Le type de machine est obligatoire.", "error"); return false; }
  info.label = machineLabel(info);
  const changed = info.label !== oldLabel;
  if (changed && cl.machines.some((m) => m !== oldLabel && m.toLowerCase() === info.label.toLowerCase())) { toast(DUP_MSG(info.label), "error"); return false; }
  try {
    const ops = [{
      ref: doc(db, "clients", docId),
      data: {
        machines: cl.machines.map((m) => (m === oldLabel ? info.label : m)),
        machinesInfo: cl.machinesInfo.filter((i) => i.label !== oldLabel).concat(info)
      }
    }];
    if (changed) {
      for (const col of ["kits", "interventions", "hypertherm"]) {
        const snap = await getDocs(query(collection(db, col), where("client", "==", cl.nom), where("machine", "==", oldLabel)));
        snap.forEach((d) => ops.push({ ref: d.ref, data: { machine: info.label } }));
      }
    }
    for (let i = 0; i < ops.length; i += 400) {
      const batch = writeBatch(db);
      ops.slice(i, i + 400).forEach((o) => batch.update(o.ref, o.data));
      await batch.commit();
    }
    toast(`Machine mise à jour (${ops.length - 1} élément(s) lié(s)).`, "success");
    return true;
  } catch (err) { console.error(err); toast("Modification échouée : " + (err.code || err.message), "error"); return false; }
}

function openMachineEditor(docId, oldLabel) {
  if(!isAdmin)return;
  const cl = clientsCache.find((c) => c.id === docId); if (!cl) return;
  const info = cl.machinesInfo.find((i) => i.label === oldLabel) || { type: oldLabel, repere: "", serie: "" };
  const inputCls = "w-full px-3 py-2 border border-slate-300 rounded-lg text-sm";
  const ov = document.createElement("div");
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[80] px-4";
  ov.innerHTML = `<form class="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-6 space-y-3"><h3 class="text-lg font-bold text-slate-800">Modifier la machine</h3><p class="text-xs text-slate-500">Les interventions, nomenclatures et le suivi Hypertherm de cette machine sont mis à jour automatiquement. Les fiches déjà imprimées ne changent pas.</p><input name="type" value="${esc(info.type)}" placeholder="Type (ex : HPR 260)" required class="${inputCls}"><input name="repere" value="${esc(info.repere)}" placeholder="Repère (ex : Atelier A)" class="${inputCls}"><input name="serie" value="${esc(info.serie)}" placeholder="N° de série" class="${inputCls}"><div class="flex gap-2 pt-2"><button type="button" data-cancel class="flex-1 py-2 bg-slate-100 rounded-xl text-sm font-bold">Annuler</button><button type="submit" class="flex-1 py-2 bg-brand-500 text-white rounded-xl text-sm font-bold">Enregistrer</button></div></form>`;
  document.body.appendChild(ov);
  ov.querySelector("[data-cancel]").addEventListener("click", () => ov.remove());
  ov.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
    const ok = await renameMachine(docId, oldLabel, { type: fd.get("type"), repere: fd.get("repere"), serie: fd.get("serie") });
    if (ok) ov.remove(); else btn.disabled = false;
  });
}
const supprimerClientParc = (docId) => confirm("Attention : supprimer ce client ?") && safe(() => deleteDoc(doc(db, "clients", docId)));

if ($("formAddClient")) {
  $("formAddClient").addEventListener("submit", async (e) => {
    if(!isAdmin){e.preventDefault();return}
    e.preventDefault();
    const input = $("newClientName"); const nom = input.value.trim(); if (!nom) return;
    if (parcClientsDB[nom]) return toast("Ce client existe déjà.", "error");
    await safe(() => addDoc(collection(db, "clients"), { nom, machines: [] }));
    input.value = "";
  });
}

// ---------------------------------------------------------------------
// HYPERTHERM (calcul des échéances)
// ---------------------------------------------------------------------
const HALF_YEAR = 182.5;

function getHTRules(modele) {
  const standard = modele === "HPR260" || modele === "MAXPRO200";
  if (standard) {
    return {
      "6M": [{ ref: "027664", nom: "Filtre à air principal" }, { ref: "028872", nom: "Coolant (Liquide ref.)" }, { ref: "027665", nom: "Filtre liquide ref." }, { ref: "128879", nom: "Kit entretien torche Std" }],
      "12M": [{ ref: "003149", nom: "Relais arc pilote" }, { ref: "003150", nom: "Contacteur principal" }, { ref: "220162", nom: "Corps de torche (Standard)" }],
      "24M": [{ ref: "023274", nom: "Pompe à eau" }, { ref: "228292", nom: "Faisceaux de torche Std" }],
      "36M": [{ ref: "027666", nom: "Ventilateurs" }, { ref: "027667", nom: "Moteur pompe" }]
    };
  }
  return {
    "6M": [{ ref: "027664", nom: "Filtre à air principal" }, { ref: "028872", nom: "Coolant 70/30" }, { ref: "027665", nom: "Filtre liquide ref." }, { ref: "428383", nom: "Kit d'entretien torche XD/XPR" }],
    "12M": [{ ref: "003149", nom: "Relais arc pilote" }, { ref: "003150", nom: "Contacteur principal" }, { ref: "428144", nom: "Corps de torche XD/XPR" }],
    "24M": [{ ref: "428384", nom: "Kit pompe à eau" }, { ref: "428385", nom: "Faisceaux de torche (Leads)" }],
    "36M": [{ ref: "027666", nom: "Ventilateurs" }, { ref: "027667", nom: "Moteur hydraulique" }]
  };
}

// Jalons tous les 6 mois d'usage effectif (corrigé : l'ancien calcul ne détectait jamais 12M/24M/36M)
// n = index du semestre : n%6==0 -> 36M, n%4==0 -> 24M, n%2==0 -> 12M, sinon 6M
function getNextHyperthermCycle(instDateStr, shifts, modele) {
  const s = shifts || 1;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const instDate = parseLocal(instDateStr);
  const rules = getHTRules(modele);

  let n = 1;
  if (instDate <= today) {
    const ageDays = Math.floor((today - instDate) / 86400000);
    n = Math.floor((ageDays * s) / HALF_YEAR) + 1;
  }
  let cycleType = "6M";
  if (n % 6 === 0) cycleType = "36M"; else if (n % 4 === 0) cycleType = "24M"; else if (n % 2 === 0) cycleType = "12M";

  const dateObj = new Date(instDate);
  dateObj.setDate(dateObj.getDate() + Math.round((n * HALF_YEAR) / s));
  return { cycleType, dateObj, parts: rules[cycleType] };
}

function purchaseText(data, cycleInfo) {
  return `Demande PDR - Préventif Hypertherm A2CIM\nClient: ${data.client}\nMachine: ${data.machine} (${data.modele})\nIntervention: ${cycleInfo.cycleType}\n\nPièces à commander :\n` +
    cycleInfo.parts.map((p) => `- [Réf: ${p.ref}] ${p.nom}`).join("\n") + "\n";
}

if (isStaff) {
  onSnapshot(query(collection(db, "hypertherm")), (snapshot) => {
    hyperthermDB = [];
    snapshot.forEach((d) => hyperthermDB.push({ ...d.data(), id: d.id }));
    hyperthermDB.sort((a, b) => String(a.dateInstallation).localeCompare(String(b.dateInstallation)));
    renderHypertherm();
  }, onListenError("hypertherm"));
}

function renderHypertherm() {
  const container = $("hypertherm-container"); if (!container) return;
  if (hyperthermDB.length === 0) { container.innerHTML = '<p class="text-slate-500 italic">Aucun générateur Hypertherm enregistré.</p>'; return; }
  container.innerHTML = hyperthermDB.map((data) => {
    const shifts = data.shifts || 1;
    const cycleInfo = getNextHyperthermCycle(data.dateInstallation, shifts, data.modele);
    const instStr = parseLocal(data.dateInstallation).toLocaleDateString("fr-FR");
    const nextStr = cycleInfo.dateObj.toLocaleDateString("fr-FR");
    const partsHTML = '<ul class="mt-3 space-y-2">' + cycleInfo.parts.map((p) =>
      `<li class="flex justify-between items-center text-xs border-b border-amber-200/50 pb-1.5"><span class="text-slate-700 font-medium">${esc(p.nom)}</span><span class="font-mono font-bold text-amber-700 bg-amber-100/50 px-2 py-0.5 rounded border border-amber-200">Réf: ${esc(p.ref)}</span></li>`).join("") + "</ul>";
    const delBtn = isAdmin ? `<button data-act="del-ht" data-id="${esc(data.id)}" class="absolute top-4 right-4 text-slate-300 hover:text-red-500"><i class="fa-solid fa-trash-can"></i></button>` : "";
    return `<div class="bg-white rounded-2xl shadow-sm border border-slate-100 p-5 relative overflow-hidden">${delBtn}<div class="flex items-center gap-3 mb-4"><div class="w-12 h-12 rounded-xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-500 text-2xl shadow-inner"><i class="fa-solid fa-bolt"></i></div><div><h3 class="font-bold text-lg text-slate-800 uppercase">${esc(data.client)} <span class="text-slate-400 font-normal mx-1">|</span> ${esc(data.machine)}</h3><p class="text-sm text-slate-500 font-medium">${esc(data.modele)} &nbsp;&bull;&nbsp; <span class="text-slate-400">Installé le ${instStr} (${esc(shifts)} Poste${shifts > 1 ? "s" : ""})</span></p></div></div><div class="bg-amber-50/50 border border-amber-100 rounded-xl p-4 mt-2"><div class="flex items-center justify-between mb-3"><span class="text-xs font-bold uppercase tracking-wider text-slate-500">Prochaine Échéance : ${esc(cycleInfo.cycleType)}</span><span class="text-[10px] font-bold px-2 py-1 rounded uppercase tracking-wider bg-amber-100 text-amber-800"><i class="fa-solid fa-calendar-day mr-1"></i> ${nextStr}</span></div><div class="flex justify-between items-center mb-1"><p class="text-amber-900 font-bold text-xs uppercase tracking-wider"><i class="fa-solid fa-boxes-stacked mr-1 text-amber-500"></i> Liste d'achat</p><button data-act="copy-ht" data-id="${esc(data.id)}" class="text-[10px] bg-amber-200 hover:bg-amber-300 text-amber-900 px-2 py-1.5 rounded-lg font-bold transition-colors shadow-sm"><i class="fa-solid fa-copy mr-1"></i> Copier</button></div>${partsHTML}</div></div>`;
  }).join("");
}

if ($("formAddHypertherm")) {
  $("formAddHypertherm").addEventListener("submit", async (e) => {
    if(!isAdmin){e.preventDefault();return}
    e.preventDefault();
    const btn = e.target.querySelector('button[type="submit"]'); const orig = btn.innerHTML;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; btn.disabled = true;
    try {
      const client = $("htClient").value, machine = $("htMachine").value, modele = $("htModel").value;
      const dateInst = $("htDateInst").value, shifts = parseInt($("htShifts").value, 10) || 1;
      if (!client || !machine) return toast("Sélectionnez un client et une machine.", "error");

      await setDoc(doc(db, "hypertherm", recurrenceId("HT", client, machine)), { client, machine, modele, dateInstallation: dateInst, shifts, timestamp: serverTimestamp() });
      const cycleInfo = getNextHyperthermCycle(dateInst, shifts, modele);
      await createIntervention({ client, machine, date: localDateStr(cycleInfo.dateObj), type: "Préventif", technicien: "Équipe A2CIM", statut: "Planifié", frequence: "Hypertherm" });
      await upsertKit(client, machine, cycleInfo.parts.map((p) => ({ ref: p.ref, nom: p.nom, qte: 1 })));

      e.target.reset(); $("htMachine").innerHTML = '<option value="" disabled selected>Machine...</option>';
      alert(`✅ ${modele} surveillé pour ${client}.\n\n📅 Prochaine révision calculée : ${cycleInfo.dateObj.toLocaleDateString("fr-FR")} (${cycleInfo.cycleType}).`);
    } catch (err) { console.error(err); toast("Erreur : " + (err.code || err.message), "error"); }
    finally { btn.innerHTML = orig; btn.disabled = false; }
  });
}
const supprimerHypertherm = (id) => confirm("Arrêter la surveillance ?") && safe(() => deleteDoc(doc(db, "hypertherm", id)));

// ---------------------------------------------------------------------
// STATUTS & CALENDRIER
// ---------------------------------------------------------------------
const statusConfig = {
  "En retard": { bg: "#fef2f2", border: "#ef4444", text: "#b91c1c", color: "#ef4444" },
  "En cours": { bg: "#fff7ed", border: "#f97316", text: "#c2410c", color: "#f97316" },
  "Planifié": { bg: "#eff6ff", border: "#3b82f6", text: "#1d4ed8", color: "#3b82f6" },
  "Terminé": { bg: "#f0fdf4", border: "#22c55e", text: "#15803d", color: "#22c55e" },
  "Archivé": { bg: "#f3f4f6", border: "#d1d5db", text: "#374151", color: "#9ca3af" }
};

function initCalendar() {
  const el = $("calendar");
  if (!el || typeof FullCalendar === "undefined") return;
  if (fullCalendarInstance) fullCalendarInstance.destroy();
  const mobile = window.innerWidth < 768;
  fullCalendarInstance = new FullCalendar.Calendar(el, {
    initialView: mobile ? "listMonth" : "dayGridMonth", locale: "fr", weekNumbers: true, weekText: "S",
    editable:isAdmin, eventDurationEditable:false, eventDrop:info=>pro68?.move(info),dayMaxEvents: 2, moreLinkClick: "listDay",
    headerToolbar: { left: "prev,next today", center: "title", right: mobile ? "" : "dayGridMonth,listDay" },
    buttonText: { today: "Aujourd'hui", month: "Mois", list: "Jour" }, height: "100%", events: [],
    eventClick: (info) => (isClient ? pro68?.readOnly(info.event.id) : info.event.extendedProps && info.event.extendedProps.multiJours ? openDossier(info.event.id) : ouvrirActionModal(info.event)),
    dateClick: (info) => fullCalendarInstance.changeView("listDay", info.dateStr)
  });
  fullCalendarInstance.render();
}

function updateCalendarEvents() {
  if (!fullCalendarInstance) return;
  fullCalendarInstance.removeAllEvents();
  const todayStr = localDateStr();
  const preventifDates = new Set();
  allInterventions.forEach((data) => {
    if(pro68 && !pro68.filter(data))return;
    if (currentClientFilter !== "ALL" && data.client !== currentClientFilter) return;
    if (currentTypeFilter !== "ALL" && data.type !== currentTypeFilter) return;
    let color = statusConfig[data.statut]?.color || "#3b82f6";
    if (data.statut !== "Terminé" && data.date < todayStr && !data.multiJours) color = "#ef4444";
    else if (data.statut === "Planifié" && data.type === "Curatif") color = "#ef4444";
    if (data.type === "Préventif") preventifDates.add(data.date);
    const calIcon = data.sousType === "Installation" ? "🏗️" : data.multiJours ? "📂" : data.type === "Curatif" ? "🚨" : "🔧";
    const affTxt = !isClient && data.affaire ? ` [Aff. ${data.affaire}]` : "";
    fullCalendarInstance.addEvent({
      id: data.id, editable:isAdmin && !data.multiJours && ["Planifié","En retard"].includes(data.statut), title: `${calIcon} ${data.client} - ${data.machine}${affTxt}`, start: data.date,
      backgroundColor: pro68?.color(data)||color, borderColor: color,
      extendedProps: { client: data.client, statut: data.statut, frequence: data.frequence || "Ponctuel", type: data.type, machine: data.machine, technicien: data.technicien, multiJours: !!data.multiJours, affaire: data.affaire || "", sousType: data.sousType || "" }
    });
  });
  preventifDates.forEach((d) => fullCalendarInstance.addEvent({ start: d, display: "background", backgroundColor: "#f1f5f9" }));
}

if ($("calendarClientFilter")) $("calendarClientFilter").addEventListener("change", (e) => { currentClientFilter = e.target.value; updateCalendarEvents(); });
if ($("calendarTypeFilter")) $("calendarTypeFilter").addEventListener("change", (e) => { currentTypeFilter = e.target.value; updateCalendarEvents(); });
initCalendar();

// ---------------------------------------------------------------------
// MODAL D'ACTION (MACHINE INDIVIDUELLE)
// ---------------------------------------------------------------------
const actionModal = $("eventActionModal");

function ouvrirActionModal(eventOrId) {
  let id, props;
  if (typeof eventOrId === "string") {
    const i = allInterventions.find((x) => x.id === eventOrId); if (!i) return;
    id = i.id; props = { client: i.client, machine: i.machine, statut: i.statut, frequence: i.frequence || "Ponctuel", type: i.type };
  } else {
    if (eventOrId.display === "background") return;
    id = eventOrId.id; props = eventOrId.extendedProps;
  }
  const exact = allInterventions.find((x) => x.id === id);
  $("actionModalTitle").textContent = props.machine;
  $("actionModalSub").textContent = `${props.client} | ${exact && exact.sousType === "Installation" ? "Installation" : props.frequence}`;
  $("actionEventId").value = id; $("actionEventDate").value = exact ? exact.date : "";
  $("actionEventClient").value = props.client; $("actionEventType").value = props.type;
  const affBadge = $("actionModalAffaireBadge");
  if (affBadge) {
    if (!isClient && exact && exact.affaire) { affBadge.textContent = `Aff. ${exact.affaire}`; affBadge.classList.remove("hidden"); }
    else { affBadge.textContent = ""; affBadge.classList.add("hidden"); }
  }

  $("btnSetEnCours").style.display = isStaff && props.statut === "Planifié" ? "block" : "none";
  $("btnSetTermine").style.display = isStaff && props.statut !== "Terminé" ? "block" : "none";
  $("deleteOptionsDiv").style.display = isAdmin ? "block" : "none";
  if ($("btnEditActionAffaire")) $("btnEditActionAffaire").style.display = isAdmin ? "inline-block" : "none";

  const kit = kitsDB[kitKey(props.client, props.machine)];
  const ul = $("actionModalPDRList");
  if (props.type === "Préventif" && kit && kit.pieces.length > 0) {
    ul.innerHTML = kit.pieces.map((p) => `<li><span class="font-black bg-white text-brand-700 px-2 py-0.5 rounded mr-2 border border-brand-100">${esc(p.qte)}x</span> [${esc(p.ref)}] ${esc(p.nom)}</li>`).join("");
    $("actionModalPDR").classList.remove("hidden");
  } else { ul.innerHTML = ""; $("actionModalPDR").classList.add("hidden"); }
  pro68?.action(exact);
  actionModal.classList.remove("hidden"); actionModal.classList.add("flex");
}
function fermerActionModal() { actionModal.classList.add("hidden"); actionModal.classList.remove("flex"); }

$("btnCloseActionModal").addEventListener("click", fermerActionModal);
if ($("btnEditActionAffaire")) $("btnEditActionAffaire").addEventListener("click", () => {
  const id = $("actionEventId").value;
  fermerActionModal();
  editAnyAffaire(id);
});
$("btnDeleteEvent").addEventListener("click", async () => {
  if(!isAdmin)return;
  if (!confirm("Supprimer l'intervention pour cette machine uniquement ?")) return;
  const id = $("actionEventId").value;
  const intv = allInterventions.find((x) => x.id === id);
  await safe(async () => {
    await deleteDoc(doc(db, "interventions", id));
    if (intv && !intv.multiJours) {
      const techs = parseTechList(intv.technicien);
      if (intv.type === "Curatif") {
        const remainingCurSameDay = allInterventions.filter((x) => x.id !== id && x.type === "Curatif" && !x.multiJours && x.client === intv.client && x.date === intv.date);
        for (const tech of techs) {
          await removePointageSource(intv.date, tech, "cur_" + intv.id);
          if (remainingCurSameDay.length === 0) await removePointageSource(intv.date, tech, "cur_parc_" + recurrenceId(intv.client, intv.date));
        }
      } else if (intv.type === "Préventif") {
        const remainingPrev = [...allInterventions, ...archivedInterventions].filter((x) => x.id !== id && x.type === "Préventif" && x.client === intv.client && x.date === intv.date && (x.statut === "Terminé" || x.statut === "Archivé"));
        if (remainingPrev.length === 0) {
          for (const tech of techs) {
            await removePointageSource(intv.date, tech, "prev_" + recurrenceId(intv.client, intv.date));
          }
        }
      }
    }
  });
  fermerActionModal();
});
$("btnSetEnCours").addEventListener("click", async () => {
  if(pro68) await pro68.start($("actionEventId").value);
  else await safe(() => updateDoc(doc(db, "interventions", $("actionEventId").value), { statut: "En cours" }));
  fermerActionModal();
});

async function planNextOccurrence(intv) {
  if(!isAdmin)return;
  const freq = intv.frequence || "Ponctuel";
  if (freq === "Hypertherm") {
    const ht = hyperthermDB.find((h) => h.client === intv.client && h.machine === intv.machine);
    if (!ht) throw Error("Complétez la configuration Hypertherm avant de planifier la suite.");
    const cycleInfo = getNextHyperthermCycle(ht.dateInstallation, ht.shifts || 1, ht.modele);
    await createIntervention({ client: intv.client, machine: intv.machine, date: localDateStr(cycleInfo.dateObj), type: "Préventif", technicien: "Équipe A2CIM", statut: "Planifié", frequence: "Hypertherm" });
    await upsertKit(intv.client, intv.machine, cycleInfo.parts.map((p) => ({ ref: p.ref, nom: p.nom, qte: 1 })));
  } else if (freq !== "Ponctuel") {
    const months = { Mensuel: 1, Trimestriel: 3, Semestriel: 6, Annuel: 12 }[freq];
    if (!months) return;
    await createIntervention({ client: intv.client, machine: intv.machine, date: localDateStr(addMonths(parseLocal(intv.date), months)), type: intv.type, technicien: intv.technicien, statut: "Planifié", frequence: freq });
  }
}

$("btnSetTermine").addEventListener("click", async () => {
  const btn = $("btnSetTermine"); const orig = btn.innerHTML;
  const intv = allInterventions.find((i) => i.id === $("actionEventId").value);
  if (!intv || intv.statut === "Terminé") { fermerActionModal(); return; }
  btn.innerHTML = SPINNER + "Validation..."; btn.disabled = true;
  try {
    await minuter68(intv.id,"stop");
    if(isAdmin)await planNextOccurrence(intv);
    else if(intv.frequence&&intv.frequence!=="Ponctuel")toast("Visite terminée. La prochaine visite est à planifier par le responsable.","info");
    await syncInterventionToPointage({ ...intv, statut: "Terminé" }, { preserveExistingHours: true });
  } catch (err) { console.error(err); toast("Erreur lors de la validation : " + (err.code || err.message), "error"); }
  finally { btn.innerHTML = orig; btn.disabled = false; fermerActionModal(); }
});

// ---------------------------------------------------------------------
// TABLEAU DE BORD (GROUPÉ, 3 COLONNES)
// ---------------------------------------------------------------------
const interventionsQuery = isClient ? query(collection(db, "interventions"), where("client", "==", myClientName)) : query(collection(db, "interventions"), orderBy("date", "asc"));
onSnapshot(interventionsQuery, ...(window.Atelier?[{includeMetadataChanges:true}]:[]), (snapshot) => {
  const urgent = $("urgent-tasks-container"), upcoming = $("upcoming-tasks-container"), completed = $("completed-tasks-container");
  let urgentHTML = "", upcomingHTML = "", completedHTML = "";
  allInterventions = []; archivedInterventions = []; knownIds = new Set(); groupedInterventionsGlobal = {};
  let active = 0, retard = 0, enCours = 0, termine = 0;
  const todayStr = localDateStr();

  const docsSorted = snapshot.docs.map((docSnap) => ({ ...docSnap.data(), id: docSnap.id }));
  if (isClient) docsSorted.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  docsSorted.forEach((data) => {
    data.technicien = affectationEquipe(data.technicien);
    knownIds.add(data.id);
    if (data.statut === "Archivé") { archivedInterventions.push(data); return; }
    allInterventions.push(data);

    const isRetard = data.date < todayStr && !data.multiJours;
    if (data.statut === "Terminé") termine++;
    else {
      active++;
      if (data.statut === "En retard" || isRetard) retard++;
      if (data.statut === "En cours") enCours++;
    }
    const dateAffichee = data.date ? parseLocal(data.date).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric" }) : "";
    let config = statusConfig[data.statut] || statusConfig["Planifié"];
    if (isRetard && data.statut === "Planifié") config = statusConfig["En retard"];
    const lateNow = isRetard && data.statut !== "Terminé";
    const groupKey = data.multiJours ? `dossier_${data.id}` : `${data.client}_${data.date}_${data.type}_${lateNow ? "Retard" : data.statut}`;
    if (!groupedInterventionsGlobal[groupKey]) {
      groupedInterventionsGlobal[groupKey] = { client: data.client, dateAffichee, type: data.type, statut: isRetard && data.statut === "Planifié" ? "En retard" : data.statut, isRetard, config, machines: [], multi: !!data.multiJours, dossierId: data.id, affaire: data.affaire || "", sousType: data.sousType || "" };
    }
    if (data.affaire && !groupedInterventionsGlobal[groupKey].affaire) groupedInterventionsGlobal[groupKey].affaire = data.affaire;
    groupedInterventionsGlobal[groupKey].machines.push(data);
  });

  Object.keys(groupedInterventionsGlobal).forEach((key) => {
    const g = groupedInterventionsGlobal[key];
    const warn = g.isRetard && g.statut !== "Terminé" ? '<span class="text-red-500 font-bold text-xs"><i class="fa-solid fa-triangle-exclamation"></i></span>' : "";
    const instBadge = g.sousType === "Installation" ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 uppercase">Installation</span>' : "";
    const affBadge = !isClient && g.affaire ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-100 text-purple-800">Aff. ${esc(g.affaire)}</span>` : "";
    const card = `<div data-act="${g.multi ? "dossier" : "group"}" data-key="${esc(key)}" data-id="${esc(g.dossierId || "")}" class="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden flex items-center justify-between hover:shadow-md transition-shadow cursor-pointer"><div class="w-2 self-stretch border-l-4" style="background-color:${g.config.bg};border-color:${g.config.border};"></div><div class="p-4 flex-1 flex items-center justify-between"><div><div class="flex items-center gap-2 mb-1 flex-wrap"><h3 class="font-bold text-slate-800 text-base uppercase">${esc(g.client)}</h3>${warn}${instBadge}${affBadge}</div><p class="text-sm text-slate-600 font-medium"><i class="fa-solid fa-microchip mr-1 text-slate-400"></i> ${g.multi ? (g.sousType === "Installation" ? "Installation multi-jours · " : "Dossier multi-jours · ") + esc(g.machines[0].machine) : g.machines.length + " machine(s) " + (g.statut === "Terminé" ? "achevée(s)" : "prévue(s)")}</p><p class="text-xs text-slate-500 mt-1"><i class="fa-solid fa-calendar-day mr-1"></i> ${esc(g.dateAffichee)} &nbsp;|&nbsp; <i class="fa-solid fa-wrench mr-1"></i> ${esc(g.type)}</p>${g.multi ? `<p class="text-xs font-bold text-orange-700 mt-1" data-dossier-sum="${esc(g.dossierId)}"></p>` : ""}</div><div class="px-3 py-1.5 rounded-lg text-xs font-bold uppercase" style="background-color:${g.config.bg};color:${g.config.text};border-color:${g.config.border};border-width:1px;">${esc(g.statut)}</div></div></div>`;
    if (g.statut === "Terminé") completedHTML += card;
    else if (g.type === "Curatif" || g.isRetard || g.statut === "En retard") urgentHTML += card;
    else upcomingHTML += card;
  });

  if (urgent) urgent.innerHTML = urgentHTML || '<p class="text-slate-400 text-sm italic py-2">Super ! Aucune urgence ni retard.</p>';
  if (upcoming) upcoming.innerHTML = upcomingHTML || '<p class="text-slate-400 text-sm italic py-2">Aucune maintenance préventive prévue.</p>';
  if (completed) completed.innerHTML = completedHTML || '<p class="text-slate-400 text-sm italic py-2">Aucune intervention terminée en attente de fiche.</p>';
  if ($("kpi-total")) $("kpi-total").textContent = active;
  if ($("kpi-retard")) $("kpi-retard").textContent = retard;
  if ($("kpi-encours")) $("kpi-encours").textContent = enCours;
  if ($("kpi-termine")) $("kpi-termine").textContent = termine;
  updateCalendarEvents();
  syncPassageListeners();
  renderZones();
  updateBadges();
  applyDossierSummaries();
  pro68?.refresh(snapshot);
}, onListenError("interventions"));

function ouvrirModalGroupe(groupKey) {
  const g = groupedInterventionsGlobal[groupKey]; if (!g) return;
  $("groupModalTitle").textContent = `Machines - ${g.client}`;
  $("groupModalSub").textContent = `${g.dateAffichee} | ${g.type}`;
  let html = '<div class="space-y-2 mb-4">' + g.machines.map((m) => {
    const affTag = !isClient && m.affaire ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 ml-1">Aff. ${esc(m.affaire)}</span>` : "";
    const affBtn = isAdmin ? `<button type="button" data-act="edit-affaire" data-id="${esc(m.id)}" title="${m.affaire ? "Modifier le N° d'affaire" : "Attribuer un N° d'affaire"}" class="px-2 py-1 rounded-lg bg-purple-50 hover:bg-purple-100 text-purple-700 text-xs font-bold shrink-0"><i class="fa-solid fa-briefcase"></i></button>` : "";
    return m.statut === "Terminé"
      ? `<div class="flex justify-between items-center gap-2 p-3 border border-slate-100 rounded-lg bg-green-50"><div class="min-w-0"><p class="font-bold text-slate-800">${esc(m.machine)}${affTag}</p><p class="text-xs text-green-600 mt-1 font-bold"><i class="fa-solid fa-check mr-1"></i> Achevé par ${esc(m.technicien)}</p></div>${affBtn}</div>`
      : `<div class="flex justify-between items-center gap-2 p-3 border border-slate-100 rounded-lg hover:bg-slate-50 transition-colors"><div data-act="open-intv" data-id="${esc(m.id)}" class="flex-1 min-w-0 cursor-pointer"><p class="font-bold text-slate-800">${esc(m.machine)}${affTag}</p><p class="text-xs text-slate-500 mt-1"><i class="fa-solid fa-user-gear mr-1"></i> ${esc(m.technicien)}</p></div><div class="flex items-center gap-2 shrink-0">${affBtn}<button type="button" data-act="open-intv" data-id="${esc(m.id)}" class="text-slate-300 hover:text-slate-600 px-1"><i class="fa-solid fa-chevron-right"></i></button></div></div>`;
  }).join("") + "</div>";
  if (g.statut === "Terminé" && isStaff) {
    html += `<div class="mt-auto pt-4 border-t border-slate-200"><button id="btnRedigerFicheGroupe" data-act="fiche-globale" data-key="${esc(groupKey)}" class="w-full bg-blue-600 hover:bg-blue-700 text-white font-bold py-3 rounded-xl shadow-md transition-transform transform hover:-translate-y-1"><i class="fa-solid fa-file-signature mr-2"></i> Rédiger la Fiche Globale (${g.machines.length} mach.)</button></div>`;
  }
  $("groupModalList").innerHTML = html;
  $("groupModal").classList.remove("hidden"); $("groupModal").classList.add("flex");
}
window.fermerModalGroupe = function () { $("groupModal").classList.add("hidden"); $("groupModal").classList.remove("flex"); };

// Préparation de la fiche : l'archivage n'a lieu qu'APRÈS l'impression (voir prepareAndPrint)
function redigerFicheGlobaleTerminee(groupKey) {
  const g = groupedInterventionsGlobal[groupKey];
  if (!g || !g.machines.length || g.machines.some(m => m.statut !== "Terminé")) return;
  if (g.machines.length === 1) return zoneFiche(g.machines[0].id);
  if (historiqueDB.some(h => !h.clotureSav && g.machines.some(m => h.interventions_ids?.includes(m.id)))) {
    return toast("Une intervention de ce groupe possède déjà une fiche. Consultez l’historique ou sélectionnez une seule intervention.", "info");
  }
  preparerFicheTerminee(g);
}

// La fiche individuelle et le regroupement explicite utilisent le même modèle de tirage.
function preparerFicheTerminee(g) {
  const unique = g.machines.length === 1 ? g.machines[0] : null;
  const allParts = {}; const machinesList = []; const allTechs = new Set();
  g.machines.forEach((m) => {
    machinesList.push(m.machine);
    if (m.technicien) String(m.technicien).split(", ").forEach((t) => allTechs.add(t));
    const kit = kitsDB[kitKey(m.client, m.machine)];
    if (kit && m.type === "Préventif") kit.pieces.forEach((p) => {
      if (!allParts[p.ref]) allParts[p.ref] = { nom: p.nom, qte: 0 };
      allParts[p.ref].qte += Number(p.qte) || 0;
    });
  });
  window.__pendingArchive = g.machines.map((m) => m.id);
  pro68?.media();
  setEditMode(null);

  $("input_fisav").value = ""; $("input_reference").value = ""; $("input_deplacements").value = "";
  if ($("input_kilometrage")) $("input_kilometrage").value = "";
  if ($("input_affaire")) $("input_affaire").value = g.affaire || (g.machines.find((m) => m.affaire) || {}).affaire || "";
  $("input_client").value = g.client;
  $("input_machine").value = unique ? unique.machine : `${g.machines.length} machines (voir détail)`;
  $("input_date").value = g.machines[0]?.date || localDateStr();
  if ($("input_date_validite")) $("input_date_validite").value = localDateStr();

  if (g.type === "Préventif") {
    $("input_forfait_ref").value = "PREV"; $("input_forfait_nom").value = "SAV-Préventif"; $("input_forfait_diag").value = unique ? "Maintenance préventive" : "Maintenance Préventive Parc";
    let t = unique ? "" : `Dans le cadre du contrat de maintenance préventive A2CIM, une intervention a été réalisée sur un parc de ${g.machines.length} équipement(s).\n\n`;
    if (!unique) t += `Machines concernées :\n- ${machinesList.join("\n- ")}\n\n`;
    t += (unique ? "CONTRÔLES EFFECTUÉS" : "📌 CONTRÔLES EFFECTUÉS SUR CHAQUE MACHINE") + " :\n- Nettoyage et dépoussiérage intégral de la source et console.\n- Vérification des tensions, des sécurités et connectiques.\n- Contrôle des pressions et purge des circuits.\n";
    const keys = Object.keys(allParts);
    if (keys.length > 0) {
      t += unique ? "\nREMPLACEMENT DES CONSOMMABLES :\n" : "\n⚙️ REMPLACEMENT GLOBAL DES CONSOMMABLES (Cumul du parc) :\n";
      keys.forEach((ref) => { t += `✓ ${allParts[ref].qte}x ${allParts[ref].nom} (Réf: ${ref})\n`; });
    }
    t += unique ? "\nRésultat : " : "\n✅ Résultat : Ensemble des équipements remis en production.";
    $("input_travaux").value = t;
  } else if (g.sousType === "Installation") {
    $("input_forfait_ref").value = "INSTALL"; $("input_forfait_nom").value = "SAV-Installation"; $("input_forfait_diag").value = "Installation et mise en service";
    $("input_travaux").value = unique ? "Détail des travaux : " : `Installation machine(s) : ${machinesList.join(", ")}\n\nDétail des travaux : `;
  } else {
    $("input_forfait_ref").value = "DEPAN"; $("input_forfait_nom").value = "SAV-Depannage"; $("input_forfait_diag").value = unique ? "Intervention curative" : "Intervention curative multi-machines";
    $("input_travaux").value = unique ? "Détail des travaux : " : `Machines concernées : ${machinesList.join(", ")}\n\nDétail des travaux : `;
  }
  const noms = [...allTechs].filter(t => TECHS.includes(t.toUpperCase()));
  $("fiche-tech-list").innerHTML = noms.map(nom => techRowHTML(nom)).join("") || techRowHTML();
  fermerModalGroupe();
  showView("fiches");
}

// ---------------------------------------------------------------------
// AJOUT D'INTERVENTION
// ---------------------------------------------------------------------
const addModal = $("addInterventionModal");
const openAddModal = () => { if(!isAdmin)return; addModal.classList.remove("hidden"); addModal.classList.add("flex"); };
const closeAddModal = () => { addModal.classList.add("hidden"); addModal.classList.remove("flex"); };
if ($("addInterventionBtn")) $("addInterventionBtn").addEventListener("click", openAddModal);
if ($("closeModalBtn")) $("closeModalBtn").addEventListener("click", closeAddModal);
if ($("cancelModalBtn")) $("cancelModalBtn").addEventListener("click", closeAddModal);

function toggleHeuresWrap() {
  const w = $("formHeuresWrap"); if (!w) return;
  w.classList.toggle("hidden", !!($("formMultiJours") && $("formMultiJours").checked));
}
function toggleMultiRow() {
  const row = $("multiJoursRow"); if (!row) return;
  const show = $("formType").value === "Curatif";
  row.classList.toggle("hidden", !show);
  if (!show) {
    $("formMultiJours").checked = false;
    $("formPanne").value = "";
    if ($("formSousType")) $("formSousType").value = "Dépannage";
  }
  toggleHeuresWrap();
}
if ($("formType")) $("formType").addEventListener("change", toggleMultiRow);
if ($("formMultiJours")) $("formMultiJours").addEventListener("change", toggleHeuresWrap);
if ($("formSousType")) $("formSousType").addEventListener("change", () => {
  if ($("formSousType").value === "Installation" && $("formMultiJours")) {
    $("formMultiJours").checked = true;
    toggleHeuresWrap();
  }
});

if ($("addInterventionForm")) {
  $("addInterventionForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if(!isAdmin)return;
    const btn = $("btnSubmit"); const orig = btn.innerHTML;
    const checked = document.querySelectorAll('input[name="tech"]:checked');
    if (checked.length === 0) return toast("Veuillez sélectionner au moins un technicien.", "error");
    const technicien = Array.from(checked).map((cb) => cb.value).join(", ");
    const client = $("formClient").value, machine = $("formMachine").value, date = $("formDate").value;
    const type = $("formType").value, frequence = $("formFrequence").value;
    const typedAffaire = ($("formAffaire") ? $("formAffaire").value : "").trim();
    const sousType = type === "Curatif" && $("formSousType") ? $("formSousType").value : "";
    const heuresCur = type === "Curatif" && $("formHeures") ? Number($("formHeures").value) : HEURES_JOUR;
    if (type === "Curatif" && !(heuresCur > 0 && heuresCur <= 24)) return toast("Saisissez une durée comprise entre 0 et 24 h, supérieure à zéro.", "error");
    if (!client || !machine || !date) return toast("Client, machine et date sont obligatoires.", "error");

    btn.innerHTML = SPINNER + "Création..."; btn.disabled = true;
    try {
      // N° d'affaire automatique uniquement pour Curatif / Installation (sur Préventif : uniquement si saisi manuellement)
      const affaire = typedAffaire || (type === "Curatif" ? await allocateAutoAffaire(date) : "");
      const base = { type, technicien, statut: "Planifié", frequence, affaire };
      if (sousType) base.sousType = sousType;
      if (type === "Curatif") base.heures = heuresCur;
      const multi = type === "Curatif" && $("formMultiJours") && $("formMultiJours").checked;
      const isFuture = date > localDateStr();
      if (multi) {
        if (machine === "TOUTES_LES_MACHINES") { toast("Un dossier multi-jours concerne une seule machine.", "error"); return; }
        const created = await createIntervention({ client, machine, date, type, technicien, statut: "En cours", frequence: "Ponctuel", multiJours: true, affaire, sousType: sousType || "Dépannage", panne: ($("formPanne").value || "").trim() });
        alert(created ? `📂 Dossier ${sousType === "Installation" ? "d'installation" : "multi-jours"} ouvert${affaire ? ` (${affaire})` : ""}. Cliquez dessus pour ajouter les passages.` : "⚠️ Une intervention identique existe déjà (doublon évité).");
      } else if (machine === "TOUTES_LES_MACHINES") {
        const batch = writeBatch(db); let ajouts = 0, doublons = 0; const createdList = [];
        for (const m of parcClientsDB[client].machines) {
          const id = recurrenceId(client, m, date, type);
          if (knownIds.has(id) || isDuplicate(client, m, date, type)) { doublons++; continue; }
          const rec = { client, machine: m, date, ...base };
          if (type === "Curatif") rec.sourcePointage = "cur_parc_" + recurrenceId(client, date);
          batch.set(doc(db, "interventions", id), { ...rec, timestamp: serverTimestamp() });
          createdList.push({ ...rec, id });
          ajouts++;
        }
        if (ajouts > 0) {
          if (!navigator.onLine) await confirmer(batch.commit());
          else await confirmer(runTransaction(db, async tx => {
            const refs = createdList.map(x => doc(db, "interventions", x.id));
            const etat = await Promise.all(refs.map(ref => tx.get(ref)));
            if (etat.some(s => s.exists())) throw new Error("Une intervention a été ajoutée entre-temps. Vérifiez le planning puis réessayez.");
            createdList.forEach(({ id, ...data }, i) => tx.set(refs[i], { ...data, timestamp:serverTimestamp() }));
          }));
        }
        if (type === "Curatif" && createdList.length > 0 && !isFuture) {
          for (const tech of parseTechList(technicien)) {
            await syncPointageEntry({ date, tech, client, detail: `Curatif (${createdList.length} mach.)`, affaire, heures: heuresCur, sourceId: "cur_parc_" + recurrenceId(client, date), statut: "estime", interventionId: createdList[0].id });
          }
        }
        alert(`${ajouts} intervention(s) planifiée(s) pour ${client} !` + (doublons ? `\n⚠️ ${doublons} doublon(s) ignoré(s).` : ""));
      } else {
        const newId = recurrenceId(client, machine, date, type);
        const created = await createIntervention({ client, machine, date, ...base });
        if (!created) alert("⚠️ Cette intervention existe déjà (doublon évité).");
        else if (type === "Curatif" && !isFuture) {
          const ok = await syncInterventionToPointage({ id: newId, client, machine, date, ...base }, { heures: heuresCur, preserveExistingHours: false, statut: "estime" });
          if (ok > 0) toast("Curatif enregistré et synchronisé dans Présence (Estimé).", "success");
        } else if (type === "Curatif" && isFuture) {
          toast("Curatif planifié (sera synchronisé dans Présence à la validation).", "info");
        }
      }
      e.target.reset(); closeAddModal(); toggleMultiRow();
    } catch (err) { console.error(err); toast("Erreur lors de la création : " + (err.code || err.message), "error"); }
    finally { btn.innerHTML = orig; btn.disabled = false; }
  });
}

// ---------------------------------------------------------------------
// NAVIGATION
// ---------------------------------------------------------------------
const navLinks = document.querySelectorAll(".nav-link");
const appViews = document.querySelectorAll(".app-view");
const addBtn = $("addInterventionBtn");
const viewsWithAddBtn = ["dashboard", "planning", "curatif", "preventif"];

function showView(target) {
  if (isClient && !CLIENT_VIEWS.includes(target)) return;
  pro68?.view(target);
  if (!$(`view-${target}`)) return;
  appViews.forEach((v) => v.classList.add("hidden"));
  $(`view-${target}`).classList.remove("hidden");
  if (target === "planning" && fullCalendarInstance) setTimeout(() => fullCalendarInstance.render(), 100);
  if (target === "docs" && isStaff) loadDocs();
  if (target === "historique" && isStaff) chargerHistorique();
  if (target === "todo" && isStaff) renderTodo();
  if (target === "pointage" && isStaff) loadPointage();
  if (addBtn) {
    if (isAdmin && viewsWithAddBtn.includes(target)) { addBtn.classList.remove("opacity-0", "pointer-events-none"); addBtn.classList.add("opacity-100"); }
    else { addBtn.classList.remove("opacity-100"); addBtn.classList.add("opacity-0", "pointer-events-none"); }
  }
  navLinks.forEach((l) => { l.classList.remove("bg-brand-800", "text-white"); l.classList.add("text-slate-400"); });
  document.querySelectorAll(`[data-view="${target}"]`).forEach((l) => { l.classList.add("bg-brand-800", "text-white"); l.classList.remove("text-slate-400"); });
}
navLinks.forEach((link) => link.addEventListener("click", (e) => { e.preventDefault(); showView(link.getAttribute("data-view")); }));

// ---------------------------------------------------------------------
// FICHE D'INTERVENTION (SAISIE, OCR, IMPRESSION)
// ---------------------------------------------------------------------
function techRowHTML(name = "", qty = 1, unit = "Heure(s)") {
  const list = typeof TECHS !== "undefined" && TECHS.length ? TECHS : ["NABIL", "MEHDI", "BELKADI", "ABDELOUAHED", "O.LAFNICHA", "ZOUHAIR"];
  const cleanName = nomEquipe(String(name || "").trim());
  const matched = list.find((t) => t.toLowerCase() === cleanName.toLowerCase()) || cleanName;
  const opts = ['<option value="">— Technicien —</option>']
    .concat(list.map((t) => `<option value="${esc(t)}"${matched === t ? " selected" : ""}>${esc(t)}</option>`));
  if (matched && !list.includes(matched)) opts.push(`<option value="${esc(matched)}" selected>${esc(matched)}</option>`);
  return `<div class="flex items-center gap-3 mb-2 tech-row"><select class="tech-name w-1/2 p-2 border border-slate-300 rounded-lg text-sm bg-white font-bold">${opts.join("")}</select><input type="number" class="tech-qty-val w-1/4 p-2 border border-slate-300 rounded-lg text-sm bg-white" placeholder="Qté" value="${esc(qty)}" step="0.5" min="0"><select class="tech-qty-unit w-1/4 p-2 border border-slate-300 rounded-lg text-sm bg-white"><option value="Heure(s)"${unit === "Heure(s)" ? " selected" : ""}>Heure(s)</option><option value="Jour(s)"${unit === "Jour(s)" ? " selected" : ""}>Jour(s)</option></select><button type="button" data-act="rm-tech" class="text-red-500 hover:text-red-700 font-bold px-2">X</button></div>`;
}
const FORFAIT_NOMS = { DEPAN: "SAV-Depannage", INSTALL: "SAV-Installation", PREV: "SAV-Préventif" };
if ($("input_forfait_ref")) {
  $("input_forfait_ref").addEventListener("change", (e) => {
    const nom = FORFAIT_NOMS[e.target.value];
    if (nom && $("input_forfait_nom")) $("input_forfait_nom").value = nom;
  });
}
// insertAdjacentHTML : ne perd plus les valeurs déjà saisies (l'ancien innerHTML += les effaçait)
window.addFicheTechnician = function () { $("fiche-tech-list").insertAdjacentHTML("beforeend", techRowHTML()); };

if ($("input_date_tirage")) {
  const n = new Date();
  $("input_date_tirage").value = localDateStr(n);
  $("input_heure_tirage").value = `${p2(n.getHours())}:${p2(n.getMinutes())}:${p2(n.getSeconds())}`;
  if ($("input_date_validite")) $("input_date_validite").value = localDateStr(n);
}

window.processOCR = async function () {
  const fileInput = $("imageInput"), status = $("ocrStatus");
  if (!fileInput.files.length) return toast("Sélectionnez ou prenez une photo !", "error");
  const file = fileInput.files[0];
  if (!file.type.startsWith("image/") || file.size > 15 * 1024 * 1024) return toast("Image invalide ou trop volumineuse (15 Mo max).", "error");
  if (typeof Tesseract === "undefined") return toast("Module OCR indisponible (connexion requise).", "error");
  status.style.color = "#2563eb"; status.innerText = "Lecture de l'image en cours...";
  try {
    const result = await Tesseract.recognize(file, "fra");
    const text = result.data.text;
    const fisav = text.match(/\b\d{2}[A-Z]{2}\d+\b/g); if (fisav) $("input_fisav").value = fisav[0];
    const ref = text.match(/SAV\s+[A-Z]+/g); if (ref) $("input_reference").value = ref[0];
    status.style.color = "#16a34a"; status.innerText = "Analyse terminée ! Vérifiez les champs extraits.";
  } catch (err) { console.error(err); status.style.color = "#dc2626"; status.innerText = "Erreur OCR (connexion requise pour la première utilisation)."; }
};

window.sendWhatsApp = function () {
  const fisav = $("input_fisav").value || "N/A", client = $("input_client").value || "Client", machine = $("input_machine").value || "Machine";
  const message = `Bonjour, voici la fiche d'intervention A2CIM.\n\n*N° FISAV :* ${fisav}\n*Client :* ${client}\n*Machine :* ${machine}\n\n(Veuillez trouver le fichier PDF en pièce jointe).`;
  window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, "_blank", "noopener");
};

// Pour une fiche simple, le statut et les heures sont validés ensemble.
// Une même fiche couvrant plusieurs machines produit une seule ligne par technicien.
async function archivePending(ids, ficheId, depuisHistorique=false) {
  if(!isStaff||!ids.length)return;
  const h=historiqueDB.find(x=>x.id===ficheId);
  const demande=depuisHistorique?"Clôturer la fiche "+(h?.numero_fisav||"")+" et archiver les interventions liées ?":"La fiche a bien été imprimée ou enregistrée ?\n\nClôturer la fiche et archiver "+(ids.length===1?"cette intervention":"ces "+ids.length+" interventions")+" ?";
  if(!confirm(demande+"\nCompte de clôture · "+auteurSav))return;
  try {
    await confirmer(runTransaction(db, async tx => {
      const ficheRef=doc(db,"historique_interventions",ficheId);
      const saved=(await tx.get(ficheRef)).data();
      if(!saved||saved.clotureSav||cleStable(saved.interventions_ids)!==cleStable(ids))throw Error("Fiche indisponible, modifiée ou déjà clôturée.");
      const fp={client:saved.client,date:saved.date_intervention,techs:saved.techniciens_intervenants,affaire:saved.numero_affaire,fisav:saved.numero_fisav};
      const refs = ids.map(id => doc(db, "interventions", id));
      const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
      const liste = snapshots.map(s => {
        if (!s.exists() || s.data().statut === "Archivé") throw new Error("Intervention absente ou déjà archivée.");
        return { ...s.data(), id: s.id };
      });
      const first = liste[0];
      if (liste.some(x => x.date !== first.date || x.client !== fp.client || x.type !== first.type))
        throw new Error("La fiche et les interventions ne correspondent plus. Vérifiez le client et la date.");
      if (first.multiJours) {
        tx.update(ficheRef,{clotureSav:acteurSav()});
        tx.update(refs[0], { statut: "Archivé", fichePointage:ficheId });
        return;
      }
      if(liste.some(i=>i.statut!=="Terminé"))throw Error("Terminez d’abord les interventions liées.");
      if (fp.date !== first.date) throw new Error("Date différente de l’intervention. Corrigez la date avant d’archiver.");
      const { parTech } = recapTemps(lignesEquipe(fp.techs));
      if (!parTech.size || [...parTech.keys()].some(n => !TECHS.includes(n)))
        throw new Error("Vérifiez les techniciens de la fiche.");
      const detail = ids.length > 1 ? first.type + " (" + ids.length + " mach.)" :
        (first.sousType === "Installation" ? "Installation · " : "") + first.machine;
      const sourceId = "fiche_" + ficheId;
      const sources = new Set(liste.flatMap(i => [i.sourcePointage, "cur_" + i.id]).filter(Boolean));
      sources.add((first.type === "Préventif" ? "prev_" : "cur_parc_") + recurrenceId(first.client, first.date));
      const techs = [...new Set([...parTech.keys(), ...liste.flatMap(x => parseTechList(x.technicien))])];
      const jours = await Promise.all(techs.map(t => tx.get(doc(db, "pointage", idJourTech(first.date, t)))));
      const affaire = fp.affaire || first.affaire || "";
      jours.forEach((jour, i) => {
        const tech = techs[i];
        const avant = jour.data()?.entrees || [];
        const entrees = avant.filter(e => {
          if (e.sourceId === sourceId) return false;
          if (!sources.has(e.sourceId) || (e.interventionId && !ids.includes(e.interventionId))) return true;
          if (e.statut === "confirme" && (e.fisav || !parTech.has(tech)))
            throw new Error("Un pointage confirmé existe déjà pour " + tech + ". Vérifiez la journée.");
          return false;
        });
        if (parTech.has(tech)) entrees.push({
          type: "chantier", client: first.client, detail, affaire, chantier: formatChantierLabel(first.client, detail, affaire),
          heures: parTech.get(tech), sourceId, statut: "confirme", interventionId: first.id, fisav: fp.fisav
        });
        else if (avant.length === entrees.length) return;
        verifierJour(entrees);
        tx.set(jour.ref, { date: first.date, tech:nomJour(jour,tech), entrees, maj: serverTimestamp(), maj_par: currentUser.email });
      });
      tx.update(ficheRef,{clotureSav:acteurSav()});
      refs.forEach(ref => tx.update(ref, { statut: "Archivé", sourcePointage: sourceId, fichePointage: ficheId }));
    }));
    if (currentFicheId === ficheId) window.__pendingArchive = [];
    const actualisee=await getDoc(doc(db,"historique_interventions",ficheId));
    if(actualisee.exists())fusionHistorique([actualisee]);
    toast("Fiche clôturée par "+auteurSav+" · Archivage confirmé.","success");
  } catch (err) {
    console.error(err);
    toast("Fiche enregistrée, archivage suspendu. Vérifiez le pointage et la clôture du mois. " + (err.code || err.message), "error");
  }
}

// Une correction de durée ne doit pas laisser les anciens totaux sur une fiche V67 pointée.
async function corrigerFiche(ref, changements, annexes=null) {
  return runTransaction(db, async tx => {
    let imagesModifiees=annexes;
    const original = await tx.get(ref);
    if (!original.exists()) throw new Error("Fiche introuvable.");
    const avant = original.data();
    if(!peutCorrigerSav(avant))throw Error("Seuls le rédacteur et le responsable peuvent corriger cette fiche.");
    const champs=Object.keys(changements).filter(k=>cleStable(changements[k])!==cleStable(avant[k]));
    if(annexes){
      const prev=await tx.get(doc(db,"pieces_sav",ref.id));
      if(cleStable(prev.data()||{})===cleStable(annexes))imagesModifiees=null;
      else champs.push('medias');
    }
    if(!champs.length)return false;
    const apres = { ...avant, ...changements };
    const champsLies = ["techniciens_intervenants", "date_intervention", "client", "numero_fisav", "numero_affaire"];
    const modifie = champsLies.some(k => cleStable(avant[k]) !== cleStable(apres[k]));
    const ids = Array.isArray(avant.interventions_ids) ? avant.interventions_ids : [];
    if (modifie && ids.length) {
      const documents = await Promise.all(ids.map(id => tx.get(doc(db,"interventions",id))));
      const lies = documents.filter(d => !d.data()?.multiJours && d.data()?.fichePointage === original.id);
      if (lies.length) {
        if (apres.client !== avant.client || apres.date_intervention !== avant.date_intervention)
          throw new Error("Conservez le client et la date de la fiche déjà pointée.");
        const heures = recapTemps(lignesEquipe(apres.techniciens_intervenants)).parTech;
        if (!heures.size || [...heures.keys()].some(n => !TECHS.includes(n)))
          throw new Error("Technicien absent ou inconnu.");
        const date = avant.date_intervention, client = avant.client;
        const jours = await Promise.all(TECHS.map(t => tx.get(doc(db,"pointage",idJourTech(date,t)))));
        const sourceId = "fiche_" + original.id;
        const modele = jours.flatMap(d => d.data()?.entrees || []).find(e => e.sourceId === sourceId);
        if (!modele) throw new Error("Pointage lié introuvable. Vérifiez la journée.");
        const affaire = apres.numero_affaire || "";
        const changementTemps = cleStable(avant.techniciens_intervenants) !== cleStable(apres.techniciens_intervenants);
        jours.forEach((jour,i) => {
          const tech = TECHS[i], lignes = jour.data()?.entrees || [];
          const ancienne = lignes.find(e => e.sourceId === sourceId);
          if (!ancienne && (!changementTemps || !heures.has(tech))) return;
          const entrees = lignes.filter(e => e.sourceId !== sourceId);
          if (!changementTemps || heures.has(tech)) {
            const base = ancienne || modele;
            entrees.push({ ...base, affaire, chantier:formatChantierLabel(client,base.detail,affaire),
              fisav:apres.numero_fisav, heures:changementTemps ? heures.get(tech) : base.heures });
          }
          verifierJour(entrees);
          tx.set(jour.ref,{date,tech:nomJour(jour,tech),entrees,maj:serverTimestamp(),maj_par:currentUser.email});
        });
        if (apres.numero_affaire !== avant.numero_affaire) lies.forEach(d => tx.update(d.ref,{affaire}));
      }
    }
    if(imagesModifiees)tx.set(doc(db,"pieces_sav",ref.id),imagesModifiees);
    const revision = Object.fromEntries(champs.filter(k=>k!=="medias").map(k => [k, avant[k] ?? null]));
    tx.update(ref,{ ...changements, modifie_le:serverTimestamp(), modifie_par:currentUser.email,modifie_nom:auteurSav,modifie_uid:currentUser.uid,
      revisions:arrayUnion({ date:new Date().toISOString(), par:currentUser.email, nom:auteurSav, uid:currentUser.uid, champs, avant:revision }) });
    return true;
  });
}

window.prepareAndPrint = async function () {
  if(pro68?.pending())return alert("Attendez la fin du chargement des pièces.");
  if(pro68 && !navigator.onLine)return alert("Revenez en ligne avant de valider la fiche. Le brouillon reste sur cet appareil.");
  const annexes=pro68?.capture();
  const fisavRaw = $("input_fisav").value.trim(), clientRaw = $("input_client").value.trim();
  const machineRaw = $("input_machine").value.trim(), dateRaw = $("input_date").value;
  const missing = [];
  if (!fisavRaw) missing.push("N° FISAV"); if (!clientRaw) missing.push("Client");
  if (!machineRaw) missing.push("Machine"); if (!dateRaw) missing.push("Date d'intervention");
  if (missing.length > 0) return alert("Veuillez remplir :\n- " + missing.join("\n- "));

  const techniciens = [...document.querySelectorAll(".tech-row")].map(row => ({
    nom: row.querySelector(".tech-name").value.trim().toUpperCase(),
    quantite: Number(row.querySelector(".tech-qty-val").value),
    unite: row.querySelector(".tech-qty-unit").value
  })).filter(t => t.nom);
  let temps;
  try {
    temps = recapTemps(techniciens);
    const liees = allInterventions.filter(x => window.__pendingArchive.includes(x.id));
    if (liees.length !== window.__pendingArchive.length) throw new Error("Intervention déjà archivée ou introuvable. Rouvrez la fiche.");
    if (liees.length === 1 && String(liees[0].machine || "").trim() !== machineRaw)
      throw new Error("Machine différente de l’intervention. Vérifiez la machine sélectionnée avant de valider.");
    if (liees.some(x => x.client !== clientRaw)) throw new Error("Client différent de celui de l’intervention.");
    if (liees.length && !liees.some(x => x.multiJours)) {
      if ([...temps.parTech.keys()].some(t => !TECHS.includes(t))) throw new Error("Sélectionnez un technicien de l’équipe.");
      if (liees.some(x => x.date !== dateRaw)) throw new Error("La date de la fiche doit correspondre à celle de l’intervention.");
      if (!techniciens.length) throw new Error("Ajoutez un technicien pour le pointage de cette intervention.");
      if ([...temps.parTech.values()].some(h => h > 24)) throw new Error("Plus de 24 h pour un technicien. Vérifiez la fiche.");
    }
  } catch (err) { return toast(err.message, "error"); }
  const nbEntier = id => Number($(id)?.value || 0);
  const nbDepl = nbEntier("input_deplacements"), kmVal = nbEntier("input_kilometrage");
  if (![nbDepl, kmVal].every(v => Number.isSafeInteger(v) && v >= 0)) return toast("Déplacements et kilomètres : indiquez des entiers positifs ou zéro.", "error");
  const btn = $("btn-generate-main");
  if (btn.disabled) return;
  const resetBtn = () => { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-print mr-2"></i> Sauvegarder & Imprimer le PDF'; };
  btn.disabled = true; btn.innerHTML = SPINNER + "Préparation PDF...";

  const reference = $("input_reference").value;
  let affaireRaw = ($("input_affaire") ? $("input_affaire").value : "").trim();
  const refForfaitPre = $("input_forfait_ref") ? $("input_forfait_ref").value : "DEPAN";
  if (!affaireRaw && refForfaitPre !== "PREV") {
    try { affaireRaw = await allocateAutoAffaire(dateRaw); }
    catch (err) { resetBtn(); return toast("Réservation impossible : " + (err.code || err.message), "error"); }
    if ($("input_affaire")) $("input_affaire").value = affaireRaw;
  }
  const dateTirage = $("input_date_tirage").value, heureTirage = $("input_heure_tirage").value;
  const dateValidite = ($("input_date_validite") && $("input_date_validite").value) || dateTirage || localDateStr();
  if ($("input_date_validite") && !$("input_date_validite").value) $("input_date_validite").value = dateValidite;
  const travaux = $("input_travaux").value;

  const refForfait = $("input_forfait_ref").value, nomForfait = $("input_forfait_nom").value, diagForfait = $("input_forfait_diag").value;
  const detailTechniciens = techniciens, total = temps.texte;
  const payload = {
    numero_fisav: fisavRaw, reference_intervention: reference, numero_affaire: affaireRaw, client: clientRaw, machine: machineRaw,
    date_intervention: dateRaw, date_tirage: `${dateTirage} ${heureTirage}`, date_validite: dateValidite,
    forfait_ref: refForfait, forfait_nom: nomForfait, forfait_diag: diagForfait, diagnostic: diagForfait,
    type_fiche: ficheType({ forfait_ref: refForfait, forfait_diag: diagForfait }),
    travaux_realises: travaux, techniciens_intervenants: detailTechniciens, total_temps: total, total_heures: temps.total, nb_deplacements: nbDepl, kilometrage: kmVal
  };
  if(annexes){payload.pieces68=true;payload.photos68=Atelier.imgOK(annexes.avant)||Atelier.imgOK(annexes.apres);}
  const idsImpression = [...window.__pendingArchive];
  try {
    if (currentFicheId) {
      // Fiche déjà enregistrée : on la met à jour et on garde l'ancienne version dans "revisions"
      const prev = historiqueDB.find((h) => h.id === currentFicheId);
      if(prev&&!peutCorrigerSav(prev))throw Error("Cette fiche a été rédigée par un autre compte.");
      const ref = doc(db, "historique_interventions", currentFicheId);
      await confirmer(corrigerFiche(ref, payload, annexes));
      if (prev) Object.assign(prev,payload);
      renderHistorique();
    } else {
      // Attendre la confirmation avant de proposer un archivage.
      const newRef = doc(collection(db, "historique_interventions"));
      const contenu={ ...payload, natureSav:idsImpression.length?"finale":estEtapeSav?"etape":"libre",redacteur_nom:auteurSav, interventions_ids: [...(window.__pendingArchive || [])], uid:currentUser.uid,email:currentUser.email,timestamp_creation:serverTimestamp() };
      if(annexes){
        const lot=writeBatch(db);
        lot.set(newRef,contenu);lot.set(doc(db,"pieces_sav",newRef.id),annexes);
        await confirmer(lot.commit());
      }else await confirmer(setDoc(newRef,contenu));
      setEditMode(newRef.id);
    }
  } catch (err) {
    console.error("Erreur historique :", err);
    resetBtn();
    return toast("Fiche non enregistrée. Impression et archivage suspendus : " + (err.code || err.message), "error");
  }

  pro68?.saved(annexes);
  let tirage;
  try {
    remplirFicheSAV(payload);
    if(window.Atelier){
      tirage=await Atelier.papier(annexes?.signature);
      tirage.classList.add("imprimerSav");
    }
  }catch(e){ resetBtn();return alert("Fiche enregistrée. Impression interrompue. "+e.message) }
  const originalTitle = document.title;
  document.title = `Fiche_${fisavRaw.replace(/[^a-zA-Z0-9]/g, "_")}_${clientRaw.replace(/[^a-zA-Z0-9]/g, "_")}`;
  const idImpression = currentFicheId;
  window.addEventListener("afterprint", async () => {
    tirage?.remove();document.title = originalTitle;
    try { await archivePending(idsImpression, idImpression); }
    finally { resetBtn(); }
  }, { once: true });
  setTimeout(() => window.print(), 300);

};

// ---------------------------------------------------------------------
// HISTORIQUE DES FICHES (consultation, correction, réimpression)
// ---------------------------------------------------------------------
const histRef = collection(db, "historique_interventions");
const HIST_PAGE = 150;
const histIndex = new Map();
let chargementHistorique = null, dernierChargement = 0, observateurHistorique;
function fusionHistorique(docs) {
  docs.forEach(d => histIndex.set(d.id, { ...d.data(), id: d.id }));
  historiqueDB = [...histIndex.values()].sort((a,b) =>
    (!isClient && ((b.timestamp_creation?.seconds || 0) - (a.timestamp_creation?.seconds || 0))) ||
    String(b.date_intervention || "").localeCompare(String(a.date_intervention || "")) || b.id.localeCompare(a.id));
  renderHistorique();
  pro68?.badgeSav();
}
const histQuery = isClient ? query(histRef, where("client", "==", myClientName)) :
  query(histRef, orderBy("timestamp_creation", "desc"), limit(HIST_PAGE));
onSnapshot(histQuery, snap => fusionHistorique(snap.docs), onListenError("historique"));
if(isStaff)onSnapshot(query(histRef,orderBy("modifie_le","desc"),limit(50)),s=>fusionHistorique(s.docs.filter(d=>d.data().modifie_le)),onListenError("corrections"));
if(isStaff)onSnapshot(query(histRef,orderBy("clotureSav.le","desc"),limit(50)),s=>fusionHistorique(s.docs.filter(d=>d.data().clotureSav)),onListenError("clôtures SAV"));

// Parcours à la demande, aussi pour les anciennes fiches sans timestamp_creation.
async function* pagesServeur(ref, taille = HIST_PAGE) {
  let dernier;
  do {
    const contraintes = [orderBy(documentId()), limit(taille)];
    if (dernier) contraintes.push(startAfter(dernier));
    const page = await getDocsFromServer(query(ref, ...contraintes));
    if (page.metadata?.hasPendingWrites) throw new Error("Des écritures restent en attente.");
    yield page.docs;
    dernier = page.docs.length === taille ? page.docs.at(-1) : null;
  } while (dernier);
}

function chargerHistorique() {
  if (isClient || Date.now() - dernierChargement < 60000) return;
  if (!navigator.onLine) return toast("Historique partiel hors ligne.", "info");
  if (chargementHistorique) return chargementHistorique;
  chargementHistorique = (async () => {
    try {
      const docs = [];
      for await (const page of pagesServeur(histRef)) docs.push(...page);
      fusionHistorique(docs);
      dernierChargement = Date.now();
    } catch (err) {
      toast("Historique partiel. Rouvrez l’historique en ligne pour compléter la recherche.", "info");
    } finally { chargementHistorique = null; }
  })();
  return chargementHistorique;
}

function renderHistorique() {
  const c = $("historique-container"); if (!c) return;
  const monthOf = (h) => String(h.date_intervention || "").slice(0, 7);
  const fillSelect = (el, allLabel, opts, current) => {
    if (!el) return;
    el.innerHTML = `<option value="">${esc(allLabel)}</option>` + opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
    el.value = opts.some(([v]) => v === current) ? current : "";
  };
  const months = [...new Set(historiqueDB.map(monthOf).filter(Boolean))].sort().reverse();
  const clients = [...new Set(historiqueDB.map((h) => h.client).filter(Boolean))].sort((x, y) => x.localeCompare(y, "fr"));
  if (!months.includes(historiqueMonth)) historiqueMonth = "";
  if (!clients.includes(historiqueClient)) historiqueClient = "";
  fillSelect($("historiqueMois"), "Tous les mois", months.map((m) => [m, new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" })]), historiqueMonth);
  fillSelect($("historiqueClient"), "Tous les clients", clients.map((x) => [x, x]), historiqueClient);

  const q = historiqueFilter.trim().toLowerCase();
  const base = historiqueDB.filter((h) =>
    (!historiqueMonth || monthOf(h) === historiqueMonth) &&
    (!historiqueClient || h.client === historiqueClient) &&
    (!q || (isClient ? [h.numero_fisav, h.client, h.machine, h.reference_intervention] : [h.numero_fisav, h.numero_affaire, h.client, h.machine, h.reference_intervention]).some((v) => String(v == null ? "" : v).toLowerCase().includes(q))));
  const cnt = { ALL: base.length, "Préventif": 0, "Curatif": 0 };
  base.forEach((h) => { cnt[ficheType(h)]++; });
  if ($("historique-chips")) {
    $("historique-chips").innerHTML = [["ALL", "Tous"], ["Préventif", "Préventif"], ["Curatif", "Curatif"]].map(([k, l]) =>
      `<button data-act="hist-type" data-type="${k}" class="px-3 py-1.5 rounded-full text-xs font-bold border ${historiqueType === k ? "bg-brand-500 text-white border-brand-500" : "bg-white text-slate-600 border-slate-200"}">${l} ${cnt[k]}</button>`).join("");
  }
  const list = base.filter((h) => historiqueType === "ALL" || ficheType(h) === historiqueType);
  if ($("historique-count")) $("historique-count").textContent = `${list.length} fiche${list.length>1?"s":""}`;
  observateurHistorique?.disconnect();
  if (list.length === 0) { c.innerHTML = '<p class="text-slate-400 text-sm italic py-4 text-center">Aucune fiche trouvée.</p>'; return; }
  const carte = (h) => {
    const date = h.date_intervention ? parseLocal(h.date_intervention).toLocaleDateString("fr-FR") : "";
    const techs = (h.techniciens_intervenants || []).map((t) => nomEquipe(t.nom)).join(", ");
    const canEdit = peutCorrigerSav(h);
    const typ = ficheType(h);
    const reopenId = isAdmin ? (Array.isArray(h.interventions_ids) ? h.interventions_ids : []).find((x) => archivedInterventions.some((z) => z.id === x && z.multiJours)) : null;
    const reopen = reopenId ? `<button data-act="dossier-restore" data-id="${esc(reopenId)}" class="shrink-0 px-3 py-2 bg-orange-100 hover:bg-orange-200 text-orange-800 text-xs font-bold rounded-lg"><i class="fa-solid fa-rotate-left mr-1"></i> Rouvrir le dossier</button>` : "";
    const typeBadge = `<span class="text-[10px] font-bold px-2 py-0.5 rounded uppercase ${typ === "Préventif" ? "bg-blue-100 text-blue-700" : "bg-orange-100 text-orange-700"}">${typ}</span>`;
    const affBadge = !isClient && h.numero_affaire ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-100 text-purple-800">Aff. ${esc(h.numero_affaire)}</span>` : "";
    const badge = isStaff && h.modifie_par ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 uppercase">Modifiée</span>' : "";
    const affBtn = canEdit ? `<button data-act="hist-affaire" data-id="${esc(h.id)}" title="${h.numero_affaire ? "Modifier le N° d'affaire" : "Attribuer un N° d'affaire"}" class="shrink-0 px-3 py-2 bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200 text-xs font-bold rounded-lg"><i class="fa-solid fa-briefcase mr-1"></i> ${h.numero_affaire ? "Affaire" : "+ Affaire"}</button>` : "";
    const btn = canEdit ? `<button data-act="open-fiche" data-id="${esc(h.id)}" class="shrink-0 px-3 py-2 bg-brand-500 hover:bg-brand-600 text-white text-xs font-bold rounded-lg"><i class="fa-solid fa-pen-to-square mr-1"></i> Modifier</button>` : "";
    return `<div class="sv-record">
    <div class="sv-rec-id">
     ${isStaff?'<button type="button" class="trace-link" data-p="traceSav" data-n="'+esc(h.id)+'">Suivi de la fiche</button>':''}
     <strong>${esc(h.numero_fisav)}</strong><div>${typeBadge}${badge}</div><small>${esc(date)}</small>
    </div>
    <div class="sv-rec-client">
     <strong>${esc(h.client)}</strong><span>${esc(h.machine)}</span>
     <small>${[techs,h.total_temps,h.nb_deplacements ? h.nb_deplacements+' dépl.':''].filter(Boolean).map(esc).join(' · ')}</small>
     ${resumeTraceSav(h)}
    </div>
    <div class="sv-rec-actions">
      ${cloturableSav(h)?'<button class="trace-close" type="button" data-p="cloreSav" data-n="'+esc(h.id)+'">Clôturer la fiche</button>':''}
      <div><button type="button" data-p="pdf" data-f="${esc(h.id)}" title="Télécharger la fiche au format A4"><svg class="i-sav" aria-hidden="true"><use href="#sav-Download"></use></svg> PDF</button><button type="button" data-act="print-fiche" data-id="${esc(h.id)}" title="Imprimer la même fiche au format A4"><svg class="i-sav" aria-hidden="true"><use href="#sav-Printer"></use></svg> Imprimer</button>${h.pieces68 && h.photos68!==false ? '<button data-p="photos" data-f="'+esc(h.id)+'">Photos</button>' : ''}</div>
      ${(btn||affBtn||reopen||affBadge)?'<div class="sv-rec-edit">'+affBadge+affBtn+btn+reopen+'</div>':''}
    </div></div>`;
  };
  c.replaceChildren();
  let debut = 0;
  function afficherSuite() {
    observateurHistorique?.disconnect();
    const taille = typeof IntersectionObserver === "undefined" ? list.length : 50;
    c.insertAdjacentHTML("beforeend", list.slice(debut, debut + taille).map(carte).join(""));
    debut += taille;
    if (debut < list.length) {
      observateurHistorique = new IntersectionObserver(([e]) => {
        if (e.isIntersecting && e.target === c.lastElementChild) afficherSuite();
      }, { rootMargin: "300px" });
      observateurHistorique.observe(c.lastElementChild);
    }
  }
  afficherSuite();
}

function setEditMode(id,etape=false) {
  estEtapeSav=etape;
  currentFicheId = id;
  const banner = $("ficheEditBanner"); if (!banner) return;
  if (id) {
    const h = historiqueDB.find((x) => x.id === id);
    $("ficheEditBannerText").textContent=(h?'Fiche '+h.numero_fisav+' · '+auteurFicheSav(h)+' · ':'Fiche enregistrée · ')+"Toute correction est datée et signalée au responsable. Pour réimprimer sans modifier, passez par l’historique.";
    banner.classList.remove("hidden");
  } else { banner.classList.add("hidden"); }
}

// Ne jamais réécrire une archive à la lecture. Proposer la correction uniquement
// dans le formulaire du rédacteur ou du responsable, sur un lien non ambigu.
function reprendreMachineSav(ids) {
  if (ids?.length !== 1 || $("input_machine").value.trim() !== "1 machine(s) (Voir détail)") return;
  const m = allInterventions.find(x=>x.id===ids[0]) || archivedInterventions.find(x=>x.id===ids[0]);
  if (!m?.machine || m.client !== $("input_client").value || m.date !== $("input_date").value) return;
  $("input_machine").value = m.machine;
  if ($("input_forfait_diag").value === "Intervention Curative Multi-machines")
    $("input_forfait_diag").value = "Intervention curative";
  toast("Machine reprise de l’intervention. Vérifiez la fiche avant de l’enregistrer.", "info");
}

function openFiche(id) {
  if(!peutCorrigerSav(historiqueDB.find(x=>x.id===id)))return;
  const h = historiqueDB.find((x) => x.id === id); if (!h) return;
  const diag = h.forfait_diag || h.diagnostic || "";
  const preventif = /pr[ée]ventive/i.test(diag);
  const isInstall = /installation/i.test(diag);
  const [dT, hT] = String(h.date_tirage || "").split(" ");
  $("input_fisav").value = h.numero_fisav || ""; $("input_reference").value = h.reference_intervention || "";
  if ($("input_affaire")) $("input_affaire").value = h.numero_affaire || "";
  $("input_client").value = h.client || ""; $("input_machine").value = h.machine || "";
  $("input_date").value = h.date_intervention || localDateStr();
  $("input_date_tirage").value = dT || localDateStr(); $("input_heure_tirage").value = hT || "";
  if ($("input_date_validite")) $("input_date_validite").value = h.date_validite || dT || h.date_intervention || localDateStr();
  const rawRef = h.forfait_ref === "INST" ? "INSTALL" : (h.forfait_ref || (preventif ? "PREV" : isInstall ? "INSTALL" : "DEPAN"));
  const fSel = $("input_forfait_ref");
  if (fSel && rawRef && !Array.from(fSel.options).some((o) => o.value === rawRef)) {
    const opt = document.createElement("option"); opt.value = rawRef; opt.textContent = rawRef; fSel.appendChild(opt);
  }
  if (fSel) fSel.value = rawRef;
  $("input_forfait_nom").value = h.forfait_nom || (preventif ? "SAV-Préventif" : isInstall ? "SAV-Installation" : "SAV-Depannage");
  $("input_forfait_diag").value = diag;
  $("input_travaux").value = h.travaux_realises || "";
  $("input_deplacements").value = h.nb_deplacements || "";
  if ($("input_kilometrage")) $("input_kilometrage").value = h.kilometrage || "";
  $("fiche-tech-list").innerHTML = (h.techniciens_intervenants || []).map((t) => techRowHTML(t.nom, t.quantite, t.unite)).join("");
  window.__pendingArchive = [];
  pro68?.media(h);
  setEditMode(id);
  reprendreMachineSav(h.interventions_ids);
  showView("fiches");
}

function newFiche() {
  if (!confirm("Vider le formulaire et commencer une nouvelle fiche ?")) return;
  pro68?.media();
  setEditMode(null); window.__pendingArchive = [];
  ["input_fisav", "input_reference", "input_affaire", "input_client", "input_machine", "input_travaux", "input_forfait_diag", "input_deplacements", "input_kilometrage"].forEach((id) => { if ($(id)) $(id).value = ""; });
  $("input_forfait_ref").value = "DEPAN"; $("input_forfait_nom").value = "SAV-Depannage";
  $("input_date").value = localDateStr();
  if ($("input_date_validite")) $("input_date_validite").value = localDateStr();
  $("fiche-tech-list").innerHTML = "";
}

if ($("historiqueSearch")) $("historiqueSearch").addEventListener("input", (e) => { historiqueFilter = e.target.value; renderHistorique(); });

// ---------------------------------------------------------------------
// DOSSIER CURATIF MULTI-JOURS (journal de passages -> une seule fiche)
// Un passage = une ligne (date + technicien) : heures et travaux de ce technicien ce jour-là.
// Nombre de déplacements = nombre de jours distincts avec au moins un passage (modifiable sur la fiche).
// ---------------------------------------------------------------------
// <PURE>
const fmtDate = (s) => { const d = parseLocal(s); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`; };

function dossierStats(passages) {
  const dates = [...new Set(passages.map((p) => p.date))].sort();
  const totals = {};
  passages.forEach((p) => {
    const k = `${p.tech}||${p.unite || "Heure(s)"}`;
    totals[k] = (totals[k] || 0) + (Number(p.qte) || 0);
  });
  return { dates, deplacements: dates.length, totals };
}

const fmtQty = (q, unite) => `${String(Math.round((Number(q) || 0) * 100) / 100).replace(".", ",")} ${unite === "Jour(s)" ? "j" : "h"}`;
function fmtTotals(list) {
  let h = 0, j = 0;
  list.forEach((p) => { if (p.unite === "Jour(s)") j += Number(p.qte) || 0; else h += Number(p.qte) || 0; });
  return [h ? fmtQty(h, "Heure(s)") : "", j ? fmtQty(j, "Jour(s)") : ""].filter(Boolean).join(" + ") || "0 h";
}

function buildDossierTravaux(intv, passages, mode) {
  const st = dossierStats(passages);
  const byTech = (x, y) => String(x.tech).localeCompare(String(y.tech), "fr");
  let t = mode === "final" ? "" : "[FICHE D'ÉTAPE : intervention en cours]\n";
  t += intv.sousType === "Installation" ? "Installation machine réalisée sur plusieurs jours.\n" : "Intervention curative réalisée sur plusieurs jours.\n";
  if (intv.panne) t += `Motif : ${intv.panne}\n`;
  t += `Machine : ${intv.machine}\n`;

  // Détail demandé par le client : heures de chaque technicien, jour par jour
  t += "\nHEURES PAR JOUR ET PAR TECHNICIEN :\n";
  st.dates.forEach((date) => {
    const day = passages.filter((p) => p.date === date).sort(byTech);
    t += `${fmtDate(date)} : ${day.map((p) => `${p.tech} ${fmtQty(p.qte, p.unite)}`).join(" · ")}  (total ${fmtTotals(day)})\n`;
  });
  const techs = [...new Set(passages.map((p) => p.tech))].sort((x, y) => String(x).localeCompare(String(y), "fr"));
  t += `TOTAL : ${techs.map((n) => `${n} ${fmtTotals(passages.filter((p) => p.tech === n))}`).join(" · ")}  (cumul ${fmtTotals(passages)})\n`;

  t += "\n📌 JOURNAL DES TRAVAUX :\n";
  st.dates.forEach((date) => {
    const byText = new Map();
    passages.filter((p) => p.date === date).sort(byTech).forEach((p) => {
      const k = String(p.travaux || "").trim();
      if (!byText.has(k)) byText.set(k, []);
      byText.get(k).push(p.tech);
    });
    byText.forEach((names, text) => { t += `\n• ${fmtDate(date)} (${names.join(", ")}) :\n${text}\n`; });
  });
  t += `\nNombre de déplacements : ${st.deplacements}`;
  return t;
}
// </PURE>

let dossierUnsub = null;
let dossierData = { id: null, passages: [] };

function closeDossier() {
  if (dossierUnsub) { dossierUnsub(); dossierUnsub = null; }
  dossierData = { id: null, passages: [] };
  ["passageForm", "dossierModal"].forEach((id) => { const el = $(id); if (el) el.remove(); });
}

function openDossier(id) {
  const intv = allInterventions.find((i) => i.id === id); if (!intv) return;
  closeDossier();
  dossierData = { id, passages: [] };
  const ov = document.createElement("div");
  ov.id = "dossierModal";
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[75] px-3 backdrop-blur-sm";
  ov.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[90vh]">
    <div class="px-5 py-4 border-b flex justify-between items-start bg-slate-50 rounded-t-2xl"><div class="min-w-0"><div class="flex items-center gap-2 flex-wrap"><h3 class="text-lg font-bold text-slate-800"><i class="fa-solid fa-folder-open text-orange-500 mr-2"></i>${intv.sousType === "Installation" ? "Installation multi-jours" : "Dossier multi-jours"}</h3>${intv.sousType === "Installation" ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 uppercase">Installation</span>' : ""}<span id="dossierAffaireBadge" class="${!isClient && intv.affaire ? "" : "hidden "}text-[10px] font-bold px-2 py-0.5 rounded bg-purple-100 text-purple-800">${!isClient && intv.affaire ? "Aff. " + esc(intv.affaire) : ""}</span>${isAdmin ? `<button data-act="dossier-affaire" data-id="${esc(id)}" class="text-xs font-bold text-indigo-600 hover:underline"><i class="fa-solid fa-hashtag mr-0.5"></i>Affaire</button>` : ""}</div><p class="text-sm text-brand-600 font-medium truncate">${esc(intv.client)} | ${esc(intv.machine)}</p>${intv.panne ? `<p class="text-xs text-slate-500 mt-1">${esc(intv.panne)}</p>` : ""}</div><button data-act="dossier-close" class="text-slate-400 hover:bg-slate-200 w-8 h-8 rounded-full shrink-0"><i class="fa-solid fa-xmark text-lg"></i></button></div>
    <div id="dossierBody" class="p-4 overflow-y-auto custom-scroll flex-1"></div>
    ${isStaff ? `<div class="p-4 border-t bg-slate-50 rounded-b-2xl space-y-2">
      <button data-act="passage-add" data-id="${esc(id)}" class="w-full py-3 bg-brand-500 hover:bg-brand-600 text-white font-bold rounded-xl"><i class="fa-solid fa-plus mr-2"></i> Ajouter un passage</button>
      <div class="grid grid-cols-2 gap-2">
        <button data-act="dossier-fiche" data-id="${esc(id)}" data-mode="etape" class="py-2.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl text-sm">Fiche d'étape</button>
        <button data-act="dossier-fiche" data-id="${esc(id)}" data-mode="final" class="py-2.5 bg-green-500 hover:bg-green-600 text-white font-bold rounded-xl text-sm">Clôturer + fiche finale</button>
      </div>
      <p class="text-[11px] text-slate-500">Fiche d'étape : le dossier reste ouvert. Fiche finale : le dossier est archivé après l'impression.</p>
      ${isAdmin ? `<button data-act="dossier-delete" data-id="${esc(id)}" class="w-full text-xs text-red-500 hover:text-red-700 font-medium">Supprimer ce dossier</button>` : ""}
    </div>` : `<div class="p-3 border-t bg-slate-50 rounded-b-2xl text-center"><button data-act="dossier-close" class="px-6 py-2 bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold rounded-xl text-sm">Fermer</button></div>`}</div>`;
  document.body.appendChild(ov);
  dossierUnsub = onSnapshot(query(collection(db, "interventions", id, "passages"), orderBy("date", "asc")), (snap) => {
    dossierData = { id, passages: snap.docs.map((d) => ({ ...passageEquipe(d.data()), id: d.id })) };
    renderDossierBody();
  }, onListenError("passages"));
}

function renderDossierBody() {
  const body = $("dossierBody"); if (!body) return;
  const ps = dossierData.passages, st = dossierStats(ps);
  const totals = Object.entries(st.totals).map(([k, v]) => { const [tech, unite] = k.split("||"); return `<span class="inline-block bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-700">${esc(tech)} : ${esc(v)} ${unite === "Jour(s)" ? "j" : "h"}</span>`; }).join(" ");
  let html = `<div class="bg-brand-50 border border-brand-100 rounded-xl p-4 mb-4"><div class="flex flex-wrap gap-4 text-sm font-bold text-brand-900 mb-2"><span><i class="fa-solid fa-route mr-1"></i>${st.deplacements} déplacement(s)</span><span><i class="fa-solid fa-list-check mr-1"></i>${ps.length} entrée(s)</span></div><div class="flex flex-wrap gap-2">${totals || '<span class="text-xs text-slate-400 italic">Aucune heure saisie.</span>'}</div></div>`;
  if (ps.length === 0) html += '<p class="text-slate-400 text-sm italic text-center py-6">Aucun passage pour l\'instant. Cliquez sur « Ajouter un passage ».</p>';
  html += st.dates.map((date) => {
    const rows = ps.filter((p) => p.date === date).map((p) => {
      const mine = isStaff && (isAdmin || p.uid === currentUser.uid);
      const edit = isStaff ? `<button data-act="passage-edit" data-did="${esc(dossierData.id)}" data-id="${esc(p.id)}" class="text-slate-400 hover:text-brand-500 px-1"><i class="fa-solid fa-pen"></i></button>` : "";
      const del = mine ? `<button data-act="passage-del" data-did="${esc(dossierData.id)}" data-id="${esc(p.id)}" class="text-slate-400 hover:text-red-500 px-1"><i class="fa-solid fa-trash-can"></i></button>` : "";
      return `<div class="px-3 py-2 border-t border-slate-100 flex justify-between gap-2"><div class="min-w-0"><p class="text-sm font-bold text-slate-800">${esc(p.tech)} <span class="font-normal text-slate-500">· ${esc(p.qte)} ${p.unite === "Jour(s)" ? "j" : "h"}</span></p><p class="text-sm text-slate-600 whitespace-pre-line break-words">${esc(p.travaux)}</p></div><div class="shrink-0 flex gap-1">${edit}${del}</div></div>`;
    }).join("");
    return `<div class="border border-slate-100 rounded-xl mb-3 overflow-hidden"><div class="bg-slate-50 px-3 py-2 text-sm font-bold text-slate-700"><i class="fa-solid fa-calendar-day mr-1 text-slate-400"></i>${fmtDate(date)}</div>${rows}</div>`;
  }).join("");
  body.innerHTML = html;
}

function openPassageForm(dossierId, passageId) {
  const editing = passageId ? dossierData.passages.find((p) => p.id === passageId) : null;
  const names = Array.from(document.querySelectorAll('input[name="tech"]')).map((cb) => cb.value);
  const field = "w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white";
  const techBlock = editing
    ? `<p class="text-sm font-bold text-slate-800">${esc(editing.tech)}</p>`
    : `<div class="grid grid-cols-2 gap-2 text-sm bg-slate-50 p-3 rounded-xl border border-slate-200">${names.map((n) => `<label class="flex items-center gap-2"><input type="checkbox" name="ptech" value="${esc(n)}" class="w-4 h-4 rounded border-slate-300"><span>${esc(n)}</span></label>`).join("")}</div>`;
  const ov = document.createElement("div");
  ov.id = "passageForm";
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[85] px-3";
  ov.innerHTML = `<form class="bg-white rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-3 max-h-[92vh] overflow-y-auto"><h3 class="text-lg font-bold text-slate-800">${editing ? "Modifier le passage" : "Ajouter un passage"}</h3>
    <div><label class="block text-xs font-bold text-slate-600 mb-1">Date</label><input type="date" name="date" required value="${esc(editing ? editing.date : localDateStr())}" ${editing ? "readonly" : ""} class="${field}"></div>
    <div><label class="block text-xs font-bold text-slate-600 mb-1">${editing ? "Technicien" : "Technicien(s) présent(s) ce jour-là"}</label>${techBlock}</div>
    <div class="flex gap-2"><div class="w-1/2"><label class="block text-xs font-bold text-slate-600 mb-1">Temps passé (par technicien)</label><input type="number" name="qte" required min="0.5" step="0.5" value="${esc(editing ? editing.qte : 8)}" class="${field}"></div><div class="w-1/2"><label class="block text-xs font-bold text-slate-600 mb-1">Unité</label><select name="unite" class="${field}"><option value="Heure(s)"${editing && editing.unite === "Jour(s)" ? "" : " selected"}>Heure(s)</option><option value="Jour(s)"${editing && editing.unite === "Jour(s)" ? " selected" : ""}>Jour(s)</option></select></div></div>
    <div><label class="block text-xs font-bold text-slate-600 mb-1">Travaux réalisés ce jour-là</label><textarea name="travaux" required rows="5" class="${field}" placeholder="Ex : diagnostic du variateur, remplacement du câble…">${esc(editing ? editing.travaux : "")}</textarea></div>
    <div class="flex gap-2 pt-1"><button type="button" data-cancel class="flex-1 py-2.5 bg-slate-100 rounded-xl text-sm font-bold">Annuler</button><button type="submit" class="flex-1 py-2.5 bg-brand-500 text-white rounded-xl text-sm font-bold">Enregistrer</button></div></form>`;
  document.body.appendChild(ov);
  ov.querySelector("[data-cancel]").addEventListener("click", () => ov.remove());
  ov.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button[type="submit"]'); btn.disabled = true;
    const ok = await savePassage(dossierId, {
      date: fd.get("date"), techs: editing ? [editing.tech] : fd.getAll("ptech"),
      qte: parseFloat(fd.get("qte")), unite: fd.get("unite"), travaux: String(fd.get("travaux") || "").trim()
    });
    if (ok) ov.remove(); else btn.disabled = false;
  });
}

async function enregistrerPassages(dossierId, p) {
  const date = p.date;
  const lignes = [...new Set(p.techs)].map(tech => {
    const id = idJourTech(date,tech);
    return { tech, id, passage:doc(db,"interventions",dossierId,"passages",id),
      presence:doc(db,"pointage",id), ancien:dossierData.passages.find(x => x.id === id) };
  });
  await runTransaction(db, async tx => {
    const dossier = await tx.get(doc(db,"interventions",dossierId));
    if (!dossier.exists() || dossier.data().statut === "Archivé") throw new Error("Dossier absent ou déjà archivé.");
    const { client, machine, sousType, affaire = "" } = dossier.data();
    const detail = sousType === "Installation" ? "Installation · " + machine : machine;
    const passages = await Promise.all(lignes.map(x => tx.get(x.passage)));
    const jours = await Promise.all(lignes.map(x => tx.get(x.presence)));
    lignes.forEach(({tech,id,passage,presence,ancien},i) => {
      const actuel = passages[i].data();
      if (cleStable(actuel ? {...passageEquipe(actuel),id} : null) !== cleStable(ancien || null))
        throw new Error("Le passage a changé. Rouvrez le dossier avant de le modifier.");
      const sourceId = "dossier_" + dossierId + "_" + id;
      const entrees = (jours[i].data()?.entrees || []).filter(e => e.sourceId !== sourceId);
      entrees.push({type:"chantier", client, detail, affaire, chantier:formatChantierLabel(client,detail,affaire),
        heures:enHeures(p.qte,p.unite), sourceId, statut:"confirme", interventionId:dossierId});
      verifierJour(entrees);
      tx.set(passage,{date,tech,qte:p.qte,unite:p.unite,travaux:p.travaux,
        uid:actuel?.uid || currentUser.uid,email:actuel?.email || currentUser.email,maj:serverTimestamp(),maj_par:currentUser.email});
      tx.set(presence,{date,tech:nomJour(jours[i],tech),entrees,maj:serverTimestamp(),maj_par:currentUser.email});
    });
  });
}

async function savePassage(dossierId, p) {
  if (!p.date) { toast("La date est obligatoire.", "error"); return false; }
  if (p.techs.length === 0) { toast("Cochez au moins un technicien.", "error"); return false; }
  if (!(p.qte > 0) || !Number.isFinite(p.qte) || enHeures(p.qte, p.unite) > 24) { toast("Indiquez une durée positive, au maximum 24 h par passage.", "error"); return false; }
  if (!p.travaux) { toast("Décrivez les travaux réalisés.", "error"); return false; }
  const existing = p.techs.filter((t) => dossierData.passages.some((x) => x.id === idJourTech(p.date, t)));
  if (existing.length > 0 && !confirm(`Une saisie existe déjà ce jour-là pour : ${existing.join(", ")}.\nLa remplacer ?`)) return false;
  try {
    if (navigator.onLine) {
      await confirmer(enregistrerPassages(dossierId,p));
      toast("Passage enregistré et synchronisé dans Présence.", "success");
      return true;
    }
    // Hors ligne, conserver la saisie dans le cache Firestore. Ne jamais annoncer
    // une synchronisation tant que le serveur n’a pas accepté les données.
    const batch = writeBatch(db);
    p.techs.forEach((t) => {
      batch.set(doc(db, "interventions", dossierId, "passages", idJourTech(p.date, t)), {
        date: p.date, tech: t, qte: p.qte, unite: p.unite === "Jour(s)" ? "Jour(s)" : "Heure(s)", travaux: p.travaux,
        uid: currentUser.uid, email: currentUser.email, maj: serverTimestamp()
      });
    });
    await confirmer(batch.commit());
    // Synchronisation automatique du passage vers le tableau de Présence & Chantiers
    const intv = allInterventions.find((i) => i.id === dossierId);
    let synced = 0;
    if (intv) {
      for (const t of p.techs) {
        if (await syncPassageToPointage(intv, { date: p.date, tech: t, qte: p.qte, unite: p.unite === "Jour(s)" ? "Jour(s)" : "Heure(s)" })) synced++;
      }
    }
    if (synced === p.techs.length) toast("Passage enregistré et synchronisé dans Présence.", "success");
    else toast("Passage enregistré. Synchronisation de présence incomplète, vérifiez le pointage.", "error");
    return true;
  } catch (err) { console.error(err); toast("Enregistrement refusé : " + (err.code || err.message), "error"); return false; }
}

function supprimerPassage(dossierId, passageId) {
  if (!confirm("Supprimer cette saisie ?")) return;
  const p = dossierData.passages.find((x) => x.id === passageId);
  return safe(async () => {
    if (!p) throw new Error("Passage introuvable.");
    const ref = doc(db, "interventions", dossierId, "passages", passageId);
    const id = idJourTech(p.date, p.tech);
    const jour = doc(db, "pointage", id);
    await runTransaction(db, async tx => {
      const avant = await tx.get(ref);
      const snap = await tx.get(jour);
      if (!avant.exists() || cleStable({...passageEquipe(avant.data()),id:passageId}) !== cleStable(p))
        throw new Error("Passage modifié entre-temps. Rouvrez le dossier.");
      const lignes = snap.data()?.entrees || [];
      const entrees = lignes.filter(e => e.sourceId !== "dossier_" + dossierId + "_" + id);
      if (entrees.length !== lignes.length) tx.update(jour,{entrees,maj:serverTimestamp(),maj_par:currentUser.email});
      tx.delete(ref);
    });
  });
}

async function supprimerDossier(id) {
  if(!isAdmin)return;
  if (!confirm("Supprimer définitivement ce dossier et tous ses passages ?")) return;
  try {
    const passagesCopy = [...dossierData.passages];
    const batch = writeBatch(db);
    passagesCopy.forEach((p) => batch.delete(doc(db, "interventions", id, "passages", p.id)));
    batch.delete(doc(db, "interventions", id));
    await batch.commit();
    for (const p of passagesCopy) {
      await removePointageSource(p.date, p.tech, "dossier_" + id + "_" + idJourTech(p.date, p.tech));
    }
    closeDossier();
    toast("Dossier supprimé.", "success");
  } catch (err) { console.error(err); toast("Suppression refusée : " + (err.code || err.message), "error"); }
}

// Rouvre un dossier clôturé : il redevient "en cours" avec tout son journal de passages
async function restoreDossier(id) {
  if(!isAdmin)return;
  if (!confirm("Rouvrir ce dossier ?\n\nIl redevient « en cours » avec tout son journal de passages. Vous pourrez corriger les saisies puis régénérer la fiche.")) return;
  await safe(() => updateDoc(doc(db, "interventions", id), { statut: "En cours" }), "Dossier rouvert : retrouvez-le dans Curatif > Ouverts.");
}

// Remplit l'éditeur de fiche avec le journal : une seule fiche, toute l'équipe, heures cumulées, nb de déplacements.
async function genererFicheDossier(id, mode) {
  const intv = allInterventions.find((i) => i.id === id); if (!intv) return;
  const ps = dossierData.id === id ? dossierData.passages : [];
  if (ps.length === 0) return toast("Ajoutez au moins un passage avant de générer la fiche.", "error");
  const st = dossierStats(ps);
  // Dossier rouvert après une première fiche finale : on propose de mettre à jour cette fiche (plus de doublon)
  let existing = null;
  if (mode === "final") {
    let candidates = historiqueDB;
    try {
      const result = await getDocsFromServer(query(histRef, where("interventions_ids", "array-contains", id)));
      fusionHistorique(result.docs);
      candidates = historiqueDB;
    } catch (err) { return toast("Vérification de l’historique impossible. Reconnectez-vous avant la fiche finale.", "error"); }
    const found = candidates.find((h) => !h.clotureSav && Array.isArray(h.interventions_ids) && h.interventions_ids.includes(id));
    if(found&&!peutCorrigerSav(found))return toast("Cette fiche existe déjà. Son rédacteur ou le responsable peut la modifier. Pour la clôturer, ouvrez l’historique.","info");
    if (found && confirm(`Une fiche existe déjà pour ce dossier (N° FISAV ${found.numero_fisav}).\n\nOK : mettre à jour cette fiche (l'ancienne version reste conservée).\nAnnuler : créer une nouvelle fiche.`)) existing = found;
  }
  const now = new Date();
  $("input_date_tirage").value = localDateStr(now);
  $("input_heure_tirage").value = `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`;
  if ($("input_date_validite")) $("input_date_validite").value = localDateStr(now);
  $("input_fisav").value = existing ? existing.numero_fisav || "" : "";
  $("input_reference").value = existing ? existing.reference_intervention || "" : "";
  if ($("input_affaire")) $("input_affaire").value = intv.affaire || (existing ? existing.numero_affaire || "" : "");
  $("input_client").value = intv.client; $("input_machine").value = intv.machine;
  $("input_date").value = st.dates[st.dates.length - 1];
  const isInst = intv.sousType === "Installation";
  $("input_forfait_ref").value = isInst ? "INSTALL" : "DEPAN";
  $("input_forfait_nom").value = isInst ? "SAV-Installation" : "SAV-Depannage";
  $("input_forfait_diag").value = intv.panne || (isInst ? "Installation machine neuve" : "Intervention curative sur plusieurs jours");
  $("input_travaux").value = buildDossierTravaux(intv, ps, mode);
  $("input_deplacements").value = st.deplacements;
  if ($("input_kilometrage")) $("input_kilometrage").value = existing ? (existing.kilometrage || "") : "";
  $("fiche-tech-list").innerHTML = Object.entries(st.totals).map(([k, v]) => { const [tech, unite] = k.split("||"); return techRowHTML(tech, v, unite); }).join("");
  window.__pendingArchive = mode === "final" ? [id] : [];
  pro68?.media(existing);
  setEditMode(existing ? existing.id : null,mode!=="final");
  closeDossier();
  showView("fiches");
  toast(existing ? "Fiche mise à jour prête : vérifiez puis imprimez (l'ancienne version est conservée)." : mode === "final" ? "Fiche finale prête : renseignez le N° FISAV puis imprimez (le dossier sera archivé ensuite)." : "Fiche d'étape prête : renseignez le N° FISAV puis imprimez.", "success");
}

// ---------------------------------------------------------------------
// BASE DOCUMENTAIRE (PDF hébergés dans le dossier docs/ du dépôt GitHub)
// Structure : docs/<constructeur>/<fichier>.pdf. La liste vient de docs/index.json
// (généré automatiquement par GitHub Actions) ou, à défaut, de l'API GitHub.
// ---------------------------------------------------------------------
const DOC_ROOT = "docs";
// Laisser vide : détection automatique pour https://<compte>.github.io/<depot>/
const DOC_GITHUB = { owner: "", repo: "", branch: "" };
// <PURE2>
const DOC_HIDDEN = new Set(["beckhoff", "cybelec", "soprolec", "fiessler", "euroboor"]);   // dossiers non affichés
const DOC_LABELS = { baisheng: "Baisheng Laser", vernet: "Vernet Behringer" };
const DOC_ORDER = ["hypertherm", "messer", "gullco", "sturmer", "behringer", "picot", "dimeco", "cesurbend", "baisheng", "ermaksan", "vernet"];
const docLabel = (n) => DOC_LABELS[n.toLowerCase()] || n.charAt(0).toUpperCase() + n.slice(1);
const docHref = (path) => DOC_ROOT + "/" + path.split("/").map(encodeURIComponent).join("/");
const docSize = (b) => (!b ? "" : b >= 1048576 ? (b / 1048576).toFixed(1).replace(".", ",") + " Mo" : Math.max(1, Math.round(b / 1024)) + " Ko");
const docCmp = (x, y) => x.localeCompare(y, "fr", { numeric: true, sensitivity: "base" });

function docListing(files, pathArr, search) {
  const q = (search || "").trim().toLowerCase();
  const visible = files.filter((f) => !DOC_HIDDEN.has(f.path.split("/")[0].toLowerCase()));
  if (q) {
    return { flat: true, folders: [], files: visible.filter((f) => f.path.toLowerCase().includes(q)).map((f) => ({ ...f, name: f.path.split("/").pop() })).sort((x, y) => docCmp(x.path, y.path)) };
  }
  const prefix = pathArr.length ? pathArr.join("/") + "/" : "";
  const folders = new Map(); const out = [];
  visible.forEach((f) => {
    if (!f.path.startsWith(prefix)) return;
    const rest = f.path.slice(prefix.length), i = rest.indexOf("/");
    if (i === -1) out.push({ ...f, name: rest });
    else { const n = rest.slice(0, i); folders.set(n, (folders.get(n) || 0) + 1); }
  });
  const rank = (n) => { const i = DOC_ORDER.indexOf(n.toLowerCase()); return i === -1 ? 999 : i; };
  return {
    flat: false,
    folders: [...folders.entries()].map(([name, count]) => ({ name, count })).sort((x, y) => (pathArr.length ? 0 : rank(x.name) - rank(y.name)) || docCmp(x.name, y.name)),
    files: out.sort((x, y) => docCmp(x.name, y.name))
  };
}
// </PURE2>

let docFiles = null, docError = "", docPath = [], docSearch = "";

async function fetchDocIndex() {
  const clean = (arr) => arr
    .map((f) => (typeof f === "string" ? { path: f } : f))
    .filter((f) => f.path && f.path !== "index.json" && !f.path.split("/").some((s) => s.startsWith(".")));
  try {
    const r = await fetch(`${DOC_ROOT}/index.json`, { cache: "no-store" });
    if (r.ok) { const j = await r.json(); return clean(Array.isArray(j) ? j : j.files || []); }
  } catch (_) { /* on tente le secours */ }
  // Secours : liste directe via l'API GitHub (dépôt public)
  const host = location.hostname;
  const owner = DOC_GITHUB.owner || (host.endsWith(".github.io") ? host.split(".")[0] : "");
  const repo = DOC_GITHUB.repo || location.pathname.split("/")[1] || "";
  if (!owner || !repo) throw new Error("Liste des documents introuvable (docs/index.json absent).");
  for (const branch of DOC_GITHUB.branch ? [DOC_GITHUB.branch] : ["main", "master"]) {
    const r = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`);
    if (!r.ok) continue;
    const j = await r.json();
    return clean(j.tree.filter((t) => t.type === "blob" && t.path.startsWith(DOC_ROOT + "/")).map((t) => ({ path: t.path.slice(DOC_ROOT.length + 1), size: t.size })));
  }
  throw new Error("Impossible de lister les documents (connexion requise ou dépôt privé).");
}

async function loadDocs() {
  if (docFiles) return renderDocs();
  docError = ""; renderDocs();
  try { docFiles = await fetchDocIndex(); }
  catch (err) { console.error(err); docError = err.message || "Erreur de chargement."; }
  renderDocs();
}

function renderDocs() {
  const c = $("docs-container"), bc = $("docs-breadcrumb"); if (!c) return;
  if (docError) { c.innerHTML = `<div class="bg-amber-50 border border-amber-200 text-amber-900 p-4 rounded-2xl text-sm font-medium"><i class="fa-solid fa-triangle-exclamation mr-2"></i>${esc(docError)}</div>`; if (bc) bc.innerHTML = ""; return; }
  if (!docFiles) { c.innerHTML = '<p class="text-slate-400 text-sm italic text-center py-8"><i class="fa-solid fa-spinner fa-spin mr-2"></i>Chargement des documents…</p>'; return; }

  const { flat, folders, files } = docListing(docFiles, docPath, docSearch);
  if (bc) {
    const crumbs = ['<button data-act="doc-nav" data-path="" class="font-bold text-brand-600 hover:underline">Base Doc.</button>'];
    docPath.forEach((seg, i) => crumbs.push(`<span class="text-slate-300">/</span><button data-act="doc-nav" data-path="${esc(docPath.slice(0, i + 1).join("/"))}" class="font-bold text-brand-600 hover:underline">${esc(i === 0 ? docLabel(seg) : seg)}</button>`));
    bc.innerHTML = flat ? `<span class="text-slate-500">${files.length} résultat(s)</span>` : crumbs.join(" ");
  }
  const folderHTML = folders.length ? `<div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">${folders.map((f) => `<button data-act="doc-folder" data-name="${esc(f.name)}" class="bg-white rounded-2xl shadow-sm border border-slate-100 p-6 flex flex-col items-center gap-2 hover:shadow-md transition-shadow"><i class="fa-solid fa-folder-open text-3xl text-amber-500"></i><span class="font-bold text-slate-800 text-sm text-center">${esc(docPath.length ? f.name : docLabel(f.name))}</span><span class="text-xs text-slate-400">${f.count} document(s)</span></button>`).join("")}</div>` : "";
  const fileHTML = files.length ? `<div class="space-y-2">${files.map((f) => {
    const isPdf = /\.pdf$/i.test(f.name);
    const where = flat ? `<span class="block text-[11px] text-slate-400 truncate">${esc(f.path.split("/").slice(0, -1).map((s, i) => (i === 0 ? docLabel(s) : s)).join(" / "))}</span>` : "";
    return `<a href="${esc(docHref(f.path))}" target="_blank" rel="noopener" class="bg-white rounded-xl shadow-sm border border-slate-100 p-4 flex items-center gap-3 hover:shadow-md hover:border-brand-100 transition"><i class="fa-solid ${isPdf ? "fa-file-pdf text-red-500" : "fa-file text-slate-400"} text-xl shrink-0"></i><span class="flex-1 min-w-0"><span class="block font-medium text-slate-800 truncate">${esc(f.name.replace(/\.[^.]+$/, "").trim())}</span>${where}</span><span class="text-xs text-slate-400 shrink-0">${esc(docSize(f.size))}</span></a>`;
  }).join("")}</div>` : "";
  const empty = !folders.length && !files.length ? `<p class="text-slate-400 text-sm italic text-center py-8">${flat ? "Aucun document ne correspond à la recherche." : "Aucun document dans ce dossier."}</p>` : "";
  const hint = isAdmin && !flat && !docPath.length ? '<p class="text-xs text-slate-400 mt-6">Pour ajouter un document : déposez le PDF dans <b>docs/&lt;constructeur&gt;/</b> sur GitHub. Il apparaît ici après quelques minutes (bouton « Actualiser »).</p>' : "";
  c.innerHTML = folderHTML + fileHTML + empty + hint;
}

if ($("docsSearch")) $("docsSearch").addEventListener("input", (e) => { docSearch = e.target.value; renderDocs(); });

// ---------------------------------------------------------------------
// ZONES PRÉVENTIF / CURATIF (suivi complet : planifié -> en cours -> à rédiger -> clôturé)
// ---------------------------------------------------------------------
// <ZONES>
// <PURE3>
function weekEndStr(todayStr) {
  const d = parseLocal(todayStr); const dow = (d.getDay() + 6) % 7;   // lundi = 0
  d.setDate(d.getDate() + (6 - dow));
  return localDateStr(d);
}
function monthEndStr(todayStr) { const d = parseLocal(todayStr); return localDateStr(new Date(d.getFullYear(), d.getMonth() + 1, 0)); }
function prevBucket(i, ctx) {
  if (i.statut === "Archivé") return "cloture";
  if (i.statut === "Terminé") return "rediger";
  if (i.date < ctx.today) return "retard";
  if (i.date <= ctx.weekEnd) return "semaine";
  if (i.date <= ctx.monthEnd) return "mois";
  return "venir";
}
function curBucket(i) {
  if (i.statut === "Archivé") return "clotures";
  if (i.statut === "Terminé") return "rediger";
  if (i.multiJours || i.statut === "En cours") return "ouverts";
  return "planifies";
}
// Type d'une fiche : enregistré, sinon déduit du forfait (PREV) ou du diagnostic ("préventive")
function ficheType(h) {
  if (h.type_fiche === "Préventif" || h.type_fiche === "Curatif") return h.type_fiche;
  const diag = h.forfait_diag || h.diagnostic || "";
  return /^PREV/i.test(h.forfait_ref || "") || /pr[ée]ventive/i.test(diag) ? "Préventif" : "Curatif";
}
// </PURE3>

const ZONES = {
  curatif: {
    type: "Curatif", archiveKey: "clotures", byClient: false, bucket: (i) => curBucket(i),
    sections: [["ouverts", "Dossiers ouverts / en cours", "fa-folder-open", "text-orange-600"], ["planifies", "Planifiés", "fa-calendar-day", "text-blue-600"], ["rediger", "À rédiger (fiche)", "fa-file-signature", "text-green-600"]],
    pills: [["ACTIFS", "Tous actifs"], ["ouverts", "Ouverts"], ["planifies", "Planifiés"], ["rediger", "À rédiger"], ["clotures", "Clôturés"]]
  },
  preventif: {
    type: "Préventif", archiveKey: "cloture", byClient: true, bucket: (i, ctx) => prevBucket(i, ctx),
    sections: [["retard", "En retard", "fa-triangle-exclamation", "text-red-600"], ["semaine", "Cette semaine", "fa-calendar-week", "text-blue-600"], ["mois", "Ce mois", "fa-calendar-days", "text-slate-600"], ["venir", "À venir", "fa-forward", "text-slate-500"], ["rediger", "À rédiger (fiche)", "fa-file-signature", "text-green-600"]],
    pills: [["ACTIFS", "Tous actifs"], ["retard", "En retard"], ["semaine", "Cette semaine"], ["mois", "Ce mois"], ["venir", "À venir"], ["rediger", "À rédiger"], ["cloture", "Clôturés"]]
  }
};
const zoneFilter = { curatif: "ACTIFS", preventif: "ACTIFS" };
const zoneSearch = { curatif: "", preventif: "" };

// Résumé en direct des dossiers multi-jours (écoute du journal de chaque dossier ouvert)
const passageSummaries = {};
const passageUnsubs = {};

function syncPassageListeners() {
  const open = new Set(allInterventions.filter((i) => i.multiJours).map((i) => i.id));
  Object.keys(passageUnsubs).forEach((id) => { if (!open.has(id)) { passageUnsubs[id](); delete passageUnsubs[id]; delete passageSummaries[id]; } });
  open.forEach((id) => {
    if (passageUnsubs[id]) return;
    passageUnsubs[id] = onSnapshot(collection(db, "interventions", id, "passages"), (snap) => {
      const ps = snap.docs.map((d) => d.data());
      const st = dossierStats(ps);
      let heures = 0, jours = 0;
      Object.entries(st.totals).forEach(([k, v]) => { if (k.split("||")[1] === "Jour(s)") jours += v; else heures += v; });
      passageSummaries[id] = { n: ps.length, dep: st.deplacements, heures, jours, last: st.dates[st.dates.length - 1] || "" };
      applyDossierSummaries();
    }, onListenError("passages"));
  });
}

function dossierSummaryText(id) {
  const s = passageSummaries[id];
  if (!s) return "Résumé du journal…";
  if (s.n === 0) return "Aucun passage saisi";
  let t = `${s.n} entrée(s) · ${s.dep} déplacement(s)`;
  if (s.heures > 0) t += ` · ${s.heures} h`;
  if (s.jours > 0) t += ` · ${s.jours} j`;
  if (s.last) t += ` · dernier : ${fmtDate(s.last)}`;
  return t;
}
function applyDossierSummaries() {
  document.querySelectorAll("[data-dossier-sum]").forEach((el) => { el.textContent = dossierSummaryText(el.dataset.dossierSum); });
}

function zoneCard(i) {
  const today = localDateStr();
  const archived = i.statut === "Archivé", done = i.statut === "Terminé";
  const late = !archived && !done && !i.multiJours && i.date < today;
  const cfg = late ? statusConfig["En retard"] : archived ? statusConfig["Archivé"] : (statusConfig[i.statut] || statusConfig["Planifié"]);
  const label = late ? "En retard" : archived ? "Clôturé" : done ? "À rédiger" : i.multiJours ? "Dossier ouvert" : i.statut;
  const date = i.date ? parseLocal(i.date).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric" }) : "";
  const freq = i.frequence && i.frequence !== "Ponctuel" ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 uppercase">${esc(i.frequence)}</span>` : "";
  const bcls = "px-3 py-2 text-xs font-bold rounded-lg";
  let btn;
  if (archived) btn = (isAdmin && i.multiJours ? `<button data-act="dossier-restore" data-id="${esc(i.id)}" class="${bcls} bg-orange-500 hover:bg-orange-600 text-white mr-2"><i class="fa-solid fa-rotate-left mr-1"></i> Rouvrir le dossier</button>` : "") + `<button data-act="zone-hist" data-client="${esc(i.client)}" class="${bcls} bg-slate-100 text-slate-700 hover:bg-slate-200"><i class="fa-solid fa-box-archive mr-1"></i> Voir les fiches</button>`;
  else if (done) btn = `<button data-act="zone-fiche" data-id="${esc(i.id)}" class="${bcls} bg-green-500 hover:bg-green-600 text-white"><i class="fa-solid fa-file-signature mr-1"></i> Rédiger la fiche</button>`;
  else if (i.multiJours) btn = `<button data-act="dossier" data-id="${esc(i.id)}" class="${bcls} bg-brand-500 hover:bg-brand-600 text-white"><i class="fa-solid fa-folder-open mr-1"></i> Ouvrir le dossier</button>`;
  else btn = `<button data-act="open-intv" data-id="${esc(i.id)}" class="${bcls} bg-brand-500 hover:bg-brand-600 text-white"><i class="fa-solid fa-screwdriver-wrench mr-1"></i> Ouvrir / Valider</button>`;
  const instBadge = i.sousType === "Installation" ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 uppercase">Installation</span>' : "";
  const affBadge = i.affaire ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-purple-100 text-purple-800">Aff. ${esc(i.affaire)}</span>` : "";
  const sum = i.multiJours && !archived ? `<p class="text-xs font-bold text-orange-700 mt-1" data-dossier-sum="${esc(i.id)}"></p>` : "";
  const panne = i.panne ? `<p class="text-xs text-slate-500 italic mt-1 truncate">${esc(i.panne)}</p>` : "";
  const affEditBtn = `<button data-act="edit-affaire" data-id="${esc(i.id)}" title="${i.affaire ? "Modifier le N° d'affaire" : "Attribuer un N° d'affaire (Sage ou auto)"}" class="${bcls} bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-200"><i class="fa-solid fa-briefcase mr-1"></i>${i.affaire ? "Affaire" : "+ Affaire"}</button>`;
  return `<div class="bg-white rounded-xl shadow-sm border border-slate-100 overflow-hidden flex"><div class="w-1.5 shrink-0" style="background-color:${cfg.border};"></div><div class="p-4 flex-1 min-w-0"><div class="flex items-start justify-between gap-2"><div class="min-w-0"><div class="flex items-center gap-2 flex-wrap"><h3 class="font-bold text-slate-800 uppercase truncate">${esc(i.client)}</h3>${instBadge}${affBadge}</div><p class="text-sm text-slate-600 truncate"><i class="fa-solid fa-microchip mr-1 text-slate-400"></i>${esc(i.machine)}</p></div><span class="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-bold uppercase" style="background-color:${cfg.bg};color:${cfg.text};border:1px solid ${cfg.border};">${esc(label)}</span></div><p class="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1"><span><i class="fa-solid fa-calendar-day mr-1"></i>${esc(date)}</span><span><i class="fa-solid fa-user-gear mr-1"></i>${esc(i.technicien || "")}</span>${freq}</p>${panne}${sum}${i.finSav?'<small class="sav-end">Intervention terminée par '+esc(i.finSav.nom)+' · '+esc(dateActionSav(i.finSav.le))+'</small>':''}<div class="mt-3 flex flex-wrap items-center gap-2">${btn}${isAdmin?affEditBtn:""}</div></div></div>`;
}

function zoneSectionHTML(def, title, icon, color, items) {
  if (!items.length) return "";
  let body;
  if (def.byClient) {
    const m = new Map();
    items.forEach((i) => { if (!m.has(i.client)) m.set(i.client, []); m.get(i.client).push(i); });
    body = [...m.entries()].map(([client, list]) => `<div class="mb-3"><p class="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">${esc(client)} · ${list.length} machine(s)</p><div class="space-y-2">${list.map((x) => zoneCard(x)).join("")}</div></div>`).join("");
  } else body = `<div class="space-y-2">${items.map((x) => zoneCard(x)).join("")}</div>`;
  return `<section class="mb-6"><h3 class="text-sm font-bold ${color} uppercase tracking-wider mb-3"><i class="fa-solid ${icon} mr-2"></i>${esc(title)} <span class="text-slate-400">(${items.length})</span></h3>${body}</section>`;
}

function renderZone(key) {
  const def = ZONES[key], box = $(`${key}-container`), pillsEl = $(`${key}-pills`);
  if (!def || !box || !pillsEl) return;
  const ctx = { today: localDateStr() }; ctx.weekEnd = weekEndStr(ctx.today); ctx.monthEnd = monthEndStr(ctx.today);
  const q = (zoneSearch[key] || "").trim().toLowerCase();
  const match = (i) => !q || [i.client, i.machine, i.technicien, i.panne, i.affaire, i.sousType].some((v) => String(v == null ? "" : v).toLowerCase().includes(q));
  const cmp = (x, y) => String(x.date).localeCompare(String(y.date)) || String(x.client).localeCompare(String(y.client));
  const active = allInterventions.filter((i) => i.type === def.type && match(i)).sort(cmp);
  const archivedAll = archivedInterventions.filter((i) => i.type === def.type && match(i)).sort((x, y) => cmp(y, x));
  const buckets = {};
  active.forEach((i) => { const k = def.bucket(i, ctx); (buckets[k] = buckets[k] || []).push(i); });
  const counts = { ACTIFS: active.length };
  counts[def.archiveKey] = archivedAll.length;
  def.sections.forEach((s) => { counts[s[0]] = (buckets[s[0]] || []).length; });
  const cur = zoneFilter[key];
  pillsEl.innerHTML = def.pills.map(([k, label]) => {
    const on = cur === k, warn = (k === "retard" || k === "rediger") && counts[k] > 0 && !on;
    return `<button data-act="zone-pill" data-zone="${key}" data-key="${k}" class="shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border ${on ? "bg-brand-500 text-white border-brand-500" : warn ? "bg-red-50 text-red-700 border-red-200" : "bg-white text-slate-600 border-slate-200"}">${esc(label)} <span class="${on ? "text-blue-100" : "text-slate-400"}">${counts[k] || 0}</span></button>`;
  }).join("");
  let html = "";
  if (cur === "ACTIFS") html = def.sections.map((s) => zoneSectionHTML(def, s[1], s[2], s[3], buckets[s[0]] || [])).join("");
  else if (cur === def.archiveKey) html = zoneSectionHTML(def, "Clôturés (100 derniers)", "fa-box-archive", "text-slate-500", archivedAll.slice(0, 100));
  else { const s = def.sections.find((x) => x[0] === cur); if (s) html = zoneSectionHTML(def, s[1], s[2], s[3], buckets[s[0]] || []); }
  box.innerHTML = html || '<p class="text-slate-400 text-sm italic text-center py-10">Aucune intervention ici.</p>';
  applyDossierSummaries();
}
function renderZones() { renderZone("curatif"); renderZone("preventif"); }
// </ZONES>

// Compteur rouge "à rédiger" sur les menus Préventif et Curatif
function updateBadges() {
  const n = (type) => allInterventions.filter((i) => i.type === type && i.statut === "Terminé").length;
  const vals = { curatif: n("Curatif"), preventif: n("Préventif"), todo: typeof todoOpenCount === "function" ? todoOpenCount() : 0 };
  document.querySelectorAll("[data-badge]").forEach((el) => {
    const v = vals[el.dataset.badge] || 0;
    el.textContent = v; el.title = el.dataset.badge === "todo" ? "Tâches ouvertes" : "Fiches à rédiger"; el.classList.toggle("hidden", v === 0);
  });
}

function openAddModalFor(type, sousType) {
  if(!isAdmin)return;
  openAddModal();
  $("formType").value = type;
  toggleMultiRow();
  if (type === "Curatif" && sousType && $("formSousType")) {
    $("formSousType").value = sousType;
    if (sousType === "Installation" && $("formMultiJours")) {
      $("formMultiJours").checked = true;
      toggleHeuresWrap();
    }
  }
}

// Depuis une ligne ou le tableau de bord, conserver exclusivement l’identifiant choisi.
function zoneFiche(id) {
  const saved=historiqueDB.find(h=>h.interventions_ids?.includes(id)&&!h.clotureSav);
  if(saved){
    historiqueFilter=saved.numero_fisav;historiqueMonth=historiqueClient='';historiqueType='ALL';
    $('historiqueSearch').value=historiqueFilter;renderHistorique();showView('historique');
    return toast("Cette fiche existe déjà. Vous pouvez la consulter ou la clôturer ici.","info");
  }
  const intervention = allInterventions.find(m => m.id === id);
  if (!intervention || intervention.statut !== "Terminé")
    return toast("Intervention absente ou non terminée. Vérifiez le planning.", "error");
  if (!String(intervention.machine || "").trim())
    return toast("Machine manquante sur l’intervention. Contactez le responsable.", "error");
  preparerFicheTerminee({ ...intervention, machines: [intervention] });
}

["curatif", "preventif"].forEach((k) => {
  const el = $(`${k}-search`);
  if (el) el.addEventListener("input", (e) => { zoneSearch[k] = e.target.value; renderZone(k); });
});
if ($("historiqueMois")) $("historiqueMois").addEventListener("change", (e) => { historiqueMonth = e.target.value; renderHistorique(); });
if ($("historiqueClient")) $("historiqueClient").addEventListener("change", (e) => { historiqueClient = e.target.value; renderHistorique(); });

// ---------------------------------------------------------------------
// TO-DO LIST PAR TECHNICIEN + PRÉSENCE & CHANTIERS (pages séparées)
// ---------------------------------------------------------------------
const TECHS = (() => {
  const l = Array.from(document.querySelectorAll('input[name="tech"]')).map((cb) => cb.value);
  return l.length ? l : ["NABIL", "MEHDI", "BELKADI", "ABDELOUAHED", "O.LAFNICHA", "ZOUHAIR"];
})();
const ls = {
  get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* ignoré */ } }
};
myTech = TECHS.find((t) => t.toLowerCase() === myTech.trim().toLowerCase()) || nomEquipe(ls.get("gmao_my_tech_"+currentUser.uid)) || "";

// <PURE5>
const HEURES_SAMEDI = 3;  // samedi matin standard (9h–12h) pré-rempli automatiquement
const ABSENCE_MOTIFS = ["Congé payé", "Congé sans solde", "Maladie", "Récupération", "Autre"];
const fmtH = (x) => String(Math.round((Number(x) || 0) * 100) / 100).replace(".", ",");
function monthDays(ym) {
  const [y, m] = ym.split("-").map(Number), n = new Date(y, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${y}-${p2(m)}-${p2(i + 1)}`);
}
function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number), x = new Date(y, m - 1 + delta, 1);
  return `${x.getFullYear()}-${p2(x.getMonth() + 1)}`;
}
const isSunday = (ds) => parseLocal(ds).getDay() === 0;
const isSaturday = (ds) => parseLocal(ds).getDay() === 6;
const isWeekend = (ds) => isSunday(ds);   // seul le dimanche est jour de repos complet
const dayRefHours = (ds) => (isSaturday(ds) ? HEURES_SAMEDI : HEURES_JOUR);
const isStudyTech = (tech) => {
  const liste = ptClotures[ptMonth]?.etudes_samedi ?? appSettings.etudes_samedi;
  return Array.isArray(liste) && liste.map(nomEquipe).includes(tech);
};
const isStudySaturday = (ds, holiday, tech) => isSaturday(ds) && !holiday && isStudyTech(tech);
function effectiveEntries(doc, holiday, ds, tech = "") {
  if (doc && Array.isArray(doc.entrees)) return doc.entrees;
  if (isSaturday(ds) && !holiday && !isStudyTech(tech)) return [{ type: "atelier", heures: HEURES_SAMEDI, autoSamedi: true }];
  return [];
}
function effectiveMonthList(techs, days, docs, feries) {
  const out = [];
  days.forEach((ds) => {
    techs.forEach((tech) => {
      const ent = effectiveEntries(docs[`${ds}__${tech}`], feries[ds], ds, tech);
      if (ent.length > 0) out.push({ date: ds, tech, entrees: ent });
    });
  });
  return out;
}
function dayTotals(entrees) {
  let worked = 0, abs = 0;
  (entrees || []).forEach((e) => { const h = Number(e.heures) || 0; if (e.type === "absence") abs += h; else worked += h; });
  return { worked, abs };
}
// Déplacement (panier) : plus d'une demi-journée chez un client, OU 2 clients ou plus dans la journée.
// L'atelier seul (ou une demi-journée exacte chez un client) = journée normale.
const q4 = (x) => Math.round(x * 4) / 4;   // arrondi au quart de journée
const clientOf = (e) => String(e.client || String(e.chantier || "").split(" · ")[0] || "").trim();
const isAtelierEntry = (e) => e.type === "atelier" || (e.type !== "absence" && clientOf(e).toLowerCase() === "atelier");
function deplacementInfo(entrees) {
  const half = HEURES_JOUR / 2, byClient = new Map(); let atelier = 0;
  (entrees || []).forEach((e) => {
    if (e.type === "absence") return;
    const h = Number(e.heures) || 0;
    if (isAtelierEntry(e)) { atelier += h; return; }
    const nom = clientOf(e), k = nom.toLowerCase();
    if (!k) return;
    const o = byClient.get(k) || { nom, heures: 0 };
    o.heures += h; byClient.set(k, o);
  });
  const clients = [...byClient.values()], clientHeures = clients.reduce((n, c) => n + c.heures, 0);
  const reason = clients.length >= 2 ? "2 clients ou plus" : clientHeures > half ? "plus d'une demi-journée chez un client" : "";
  return { deplacement: reason !== "", reason, clients, clientHeures, atelier };
}
const entryLabel = (e) => (e.type === "absence" ? `Absence (${e.motif || "Autre"})` : isAtelierEntry(e) ? "Atelier" : e.chantier || clientOf(e));

function cellInfo(doc, holiday, ds, today, tech = "") {
  const entrees = effectiveEntries(doc, holiday, ds, tech);
  const refH = dayRefHours(ds);
  const t = dayTotals(entrees), di = deplacementInfo(entrees);
  const isAutoSat = entrees.some((e) => e.autoSamedi);
  const title = entrees.map((e) => entryLabel(e) + " : " + fmtH(e.heures) + " h").join("\n")
    + (isAutoSat ? "\nSamedi 9h–12h automatique (cliquer pour modifier)" : "")
    + (di.deplacement ? `\nDéplacement : ${di.reason}` : "")
    + (holiday && t.worked > 0 ? `\nJour férié travaillé (${holiday.libelle || "Férié"})` : "");
  if (t.worked === 0 && t.abs === 0) {
    if (holiday) return { text: "F", cls: "holiday", title: holiday.libelle || "Jour férié", depl: false };
    if (isSunday(ds)) return { text: "", cls: "weekend", title: "", depl: false };
    if (isStudySaturday(ds, holiday, tech)) return { text: "E", cls: "etudes", title: "Études / Formation (samedi)", depl: false };
    if (isSaturday(ds)) return { text: "0", cls: "empty", title: "Samedi non travaillé (0 h)", depl: false };
    if (ds < today) return { text: "·", cls: "missing", title: "À compléter", depl: false };
    return { text: "", cls: "empty", title: "", depl: false };
  }
  if (t.worked === 0) return { text: t.abs >= refH ? "A" : "A" + fmtH(t.abs), cls: "absent", title, depl: false };
  if (t.abs > 0) return { text: fmtH(t.worked) + "+A", cls: "mixed", title, depl: di.deplacement };
  return { text: fmtH(t.worked), cls: t.worked > refH ? "over" : t.worked >= refH ? "full" : "part", title, depl: di.deplacement };
}
function techSummary(tech, days, docs, feries, today) {
  let worked = 0, abs = 0, joursTrav = 0, joursDepl = 0, deplacements = 0, missing = 0; const motifs = {};
  days.forEach((ds) => {
    const d = docs[`${ds}__${tech}`], ent = effectiveEntries(d, feries[ds], ds, tech), t = dayTotals(ent);
    worked += t.worked; abs += t.abs;
    if (t.worked > 0) {
      const frac = Math.min(1, q4(t.worked / HEURES_JOUR));
      joursTrav += frac;
      if (deplacementInfo(ent).deplacement) { deplacements++; joursDepl += frac; }
    }
    ent.filter((e) => e.type === "absence").forEach((e) => { const m = e.motif || "Autre"; motifs[m] = (motifs[m] || 0) + (Number(e.heures) || 0); });
    if (t.worked === 0 && t.abs === 0 && !feries[ds] && !isSunday(ds) && !isSaturday(ds) && ds < today) missing++;
  });
  return { worked, abs, joursTrav, joursDepl, joursNormaux: joursTrav - joursDepl, deplacements, missing, motifs };
}
function chantierSummary(list) {
  const m = new Map();
  list.forEach((d) => (d.entrees || []).forEach((e) => {
    if (e.type === "absence") return;
    const isAt = isAtelierEntry(e);
    const k = isAt ? "Atelier" : String(e.chantier || clientOf(e)).trim() || "(sans libellé)";
    const o = m.get(k) || { label: k, client: isAt ? "Atelier" : clientOf(e), affaire: "", total: 0, byTech: {}, days: new Set(), intvIds: new Set(), fisavs: new Set(), hasEstime: false };
    if (!isAt && e.affaire && !o.affaire) o.affaire = String(e.affaire).trim();
    if (e.interventionId) o.intvIds.add(e.interventionId);
    if (e.fisav) o.fisavs.add(e.fisav);
    if (e.statut === "estime") o.hasEstime = true;
    const h = Number(e.heures) || 0;
    o.total += h; o.byTech[d.tech] = (o.byTech[d.tech] || 0) + h; o.days.add(d.date); m.set(k, o);
  }));
  return [...m.values()].map((o) => ({ label: o.label, client: o.client, affaire: o.affaire, total: o.total, byTech: o.byTech, days: o.days.size, intvIds: [...o.intvIds], fisavs: [...o.fisavs], hasEstime: o.hasEstime })).sort((x, y) => y.total - x.total || x.label.localeCompare(y.label, "fr"));
}
const csvCell = (v) => { const s = String(v == null ? "" : v); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function pointageCsv(list, feries, ym) {
  const rows = [["Date", "Technicien", "Type", "Client / Chantier / Motif", "N° Affaire", "Heures", "Jour avec déplacement"]];
  list.slice().sort((x, y) => x.date.localeCompare(y.date) || x.tech.localeCompare(y.tech, "fr")).forEach((d) => {
    const dep = deplacementInfo(d.entrees).deplacement ? "Oui" : "Non";
    (d.entrees || []).forEach((e) => {
      const abs = e.type === "absence", at = isAtelierEntry(e);
      rows.push([fmtDate(d.date), d.tech, abs ? "Absence" : at ? "Atelier" : "Client", abs ? e.motif || "" : at ? "Atelier" : e.chantier || clientOf(e), abs || at ? "" : (e.affaire || ""), fmtH(e.heures), abs ? "" : dep]);
    });
  });
  monthDays(ym).forEach((ds) => {
    if (!isSaturday(ds) || feries[ds]) return;
    TECHS.filter(isStudyTech).forEach((tech) => {
      if (!list.some((d) => d.date === ds && d.tech === tech)) {
        rows.push([fmtDate(ds), tech, "Études / Formation", "Cours du samedi", "", "0", ""]);
      }
    });
  });
  Object.keys(feries).filter((ds) => ds.startsWith(ym)).sort().forEach((ds) => rows.push([fmtDate(ds), "Tous", "Jour férié", feries[ds].libelle || "", "", "0", ""]));
  return "\ufeff" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n");
}

// ----- Rapport mensuel imprimable (enregistré en PDF depuis la boîte d'impression) -----
const WD_LONG = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
const WD_FULL = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
function gridCellContent(ent, holiday, ds, tech) {
  const d = parseLocal(ds), dow = d.getDay();
  if (dow === 0) return { text: "", cls: "cell-sunday" };
  const hol = holiday;
  const workEnt = (ent || []).filter((e) => e.type !== "absence");
  const absEnt = (ent || []).filter((e) => e.type === "absence");
  const sat = dow === 6;
  const study = isStudySaturday(ds, hol, tech);

  const absLabels = absEnt.map((e) => {
    const m = String(e.motif || "").trim();
    if (/malad/i.test(m)) return "MALADE";
    if (/cong/i.test(m)) return "Congé";
    if (/r[ée]cup/i.test(m)) return "Récup";
    return m || "Absence";
  });

  const workLabels = [...new Set(workEnt.map((e) => (isAtelierEntry(e) ? "Atelier" : clientOf(e))).filter(Boolean))];

  if (hol) {
    if (workLabels.length > 0) return { text: `${workLabels.join(" / ")} / Férié`, cls: "cell-client" };
    return { text: hol.libelle || "Férié", cls: "cell-holiday" };
  }

  if (study) {
    if (workLabels.length > 0) return { text: workLabels.join(" / "), cls: "cell-client" };
    return { text: "COURS", cls: "cell-cours" };
  }

  if (workLabels.length > 0) {
    const all = [...workLabels, ...absLabels];
    const isAtelier = workLabels.length === 1 && workLabels[0] === "Atelier" && absLabels.length === 0;
    return { text: all.join(" / "), cls: isAtelier ? "cell-atelier" : "cell-client" };
  }

  if (absLabels.length > 0) {
    const isSick = absLabels.some((l) => l === "MALADE");
    return { text: absLabels.join(" / "), cls: isSick ? "cell-sick" : "cell-conge" };
  }

  if (sat) return { text: "Atelier", cls: "cell-atelier" };
  return { text: "", cls: "cell-empty" };
}

const RP_CSS = `<style>
@page { size: A4 landscape; margin: 6mm; }
.rp { page: report; font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 8px; width: 100%; box-sizing: border-box; }
.rp-banner { display: flex; justify-content: space-between; align-items: center; background: #1e3a8a; color: #fff; padding: 5px 12px; border-radius: 4px; margin-bottom: 5px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp-banner-left h1 { font-size: 13px; font-weight: 700; margin: 0; letter-spacing: 0.3px; text-transform: uppercase; }
.rp-banner-left p { margin: 1px 0 0; font-size: 8px; color: #dbeafe; }
.rp-banner-right { text-align: right; font-size: 8px; line-height: 1.3; }
.rp-banner-right .rp-period { font-size: 11px; font-weight: 700; text-transform: capitalize; }

/* PAGE 1 : GRILLE TEST3 (195mm max) */
.rp-page1 { display: flex; flex-direction: column; height: 195mm; justify-content: space-between; page-break-after: always; break-after: page; }
.rp table.pt-grid { width: 100% !important; border-collapse: collapse; table-layout: fixed; font-size: 8px; flex: 1; }
.rp table.pt-grid th, .rp table.pt-grid td { border: 1px solid #475569; padding: 1.5px 3px; text-align: center; vertical-align: middle; box-sizing: border-box; }
.rp table.pt-grid thead th { background: #e2e8f0; color: #0f172a; font-weight: 700; font-size: 8.5px; text-transform: uppercase; height: 20px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid thead th.col-jours { width: 14%; text-align: left; background: #cbd5e1; }
.rp table.pt-grid td.cell-day { text-align: left; font-weight: 700; background: #f8fafc; white-space: nowrap; padding-left: 4px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid tr.row-sunday td { background: #475569 !important; color: #fff; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; border-color: #334155; }
.rp table.pt-grid tr.row-holiday td { background: #c6e0b4 !important; color: #166534; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid td.cell-client { background: #fff !important; font-weight: 700; color: #0f172a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid td.cell-atelier { background: #f8fafc !important; color: #334155; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid td.cell-sick { background: #fee2e2 !important; color: #991b1b; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid td.cell-conge { background: #fef3c7 !important; color: #92400e; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.pt-grid td.cell-cours { background: #ccfbf1 !important; color: #115e59; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

.rp .rp-legend-line { display: flex; justify-content: space-between; align-items: center; font-size: 7.5px; color: #334155; margin-top: 3px; padding: 2px 6px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 3px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp .rp-swatch { display: inline-block; width: 8px; height: 8px; border: 1px solid #94a3b8; vertical-align: middle; margin-right: 3px; border-radius: 2px; }

/* PAGE 2 : TOUS LES DÉPLACEMENTS SUR 1 SEULE PAGE EN 3 COLONNES COMPACTES */
.rp-page2 { display: flex; flex-direction: column; height: 195mm; justify-content: flex-start; page-break-before: always; break-before: page; page-break-after: always; break-after: page; }
.rp-depl-grid { column-count: 3; column-gap: 8mm; width: 100%; flex: 1; }
.rp-tech-block { break-inside: avoid; page-break-inside: avoid; margin-bottom: 5px; }
.rp-tech-block h3 { font-size: 8px; font-weight: 700; color: #1e3a8a; margin: 0 0 2px; padding: 2px 5px; background: #eff6ff; border-left: 3px solid #1e3a8a; border-radius: 2px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.depl-table { width: 100% !important; border-collapse: collapse; font-size: 7.5px; margin-bottom: 2px; }
.rp table.depl-table th, .rp table.depl-table td { border: 1px solid #cbd5e1; padding: 1.5px 3px; text-align: center; }
.rp table.depl-table thead th { background: #f1f5f9; color: #334155; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.depl-table td.l { text-align: left; }
.rp table.depl-table tbody tr:nth-child(even) { background: #f8fafc; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

/* PAGE 3 : CHANTIERS & RÉCAPITULATIF SUR 1 SEULE PAGE */
.rp-page3 { display: flex; flex-direction: column; height: 195mm; justify-content: space-between; page-break-before: always; break-before: page; }
.rp-kpis { display: flex; gap: 6px; margin-bottom: 6px; }
.rp-kpi { flex: 1; border: 1px solid #cbd5e1; border-left: 3px solid #1e3a8a; background: #f8fafc; border-radius: 3px; padding: 3px 6px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp-kpi .k-lbl { font-size: 6.5px; text-transform: uppercase; color: #475569; font-weight: 700; }
.rp-kpi .k-val { font-size: 12px; font-weight: 700; color: #0f172a; margin-top: 1px; }
.rp-kpi.k-depl { border-left-color: #2563eb; background: #eff6ff; }
.rp-kpi.k-depl .k-val { color: #1d4ed8; }
.rp-kpi.k-abs { border-left-color: #dc2626; background: #fef2f2; }
.rp-kpi.k-abs .k-val { color: #b91c1c; }

.rp h2 { font-size: 9.5px; font-weight: 700; color: #1e3a8a; margin: 4px 0 3px; border-bottom: 1.5px solid #1e3a8a; padding-bottom: 1px; text-transform: uppercase; letter-spacing: 0.3px; }
.rp table.main-sub { width: 100% !important; border-collapse: collapse; font-size: 8px; margin-bottom: 6px; }
.rp table.main-sub th, .rp table.main-sub td { border: 1px solid #94a3b8; padding: 3px 5px; text-align: center; vertical-align: middle; }
.rp table.main-sub thead th { background: #1e3a8a; color: #fff; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.main-sub td.l, .rp table.main-sub th.l { text-align: left; }
.rp table.main-sub tbody tr:nth-child(even) { background: #f8fafc; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.rp table.main-sub tfoot th { background: #e2e8f0; font-weight: 700; -webkit-print-color-adjust: exact; print-color-adjust: exact; }

.rp table.sig-box { width: 100% !important; border-collapse: collapse; margin-top: 6px; }
.rp table.sig-box td { border: 1px solid #94a3b8; height: 42px; width: 50%; vertical-align: top; padding: 4px 8px; font-size: 8px; background: #fff !important; }
</style>`;

function reportHTML(o) {
  const { ym, techs, days, docs, feries, list, today, historique = [] } = o;
  const [y, m] = ym.split("-").map(Number);
  const monthLabel = new Date(y, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const sums = techs.map((t) => ({ tech: t, ...techSummary(t, days, docs, feries, today) }));
  const T = sums.reduce((a, s) => ({ worked: a.worked + s.worked, abs: a.abs + s.abs, joursTrav: a.joursTrav + s.joursTrav, joursNormaux: a.joursNormaux + s.joursNormaux, deplacements: a.deplacements + s.deplacements }), { worked: 0, abs: 0, joursTrav: 0, joursNormaux: 0, deplacements: 0 });
  const absDays = (h) => fmtH(q4(h / HEURES_JOUR));

  // --- PAGE 1 : Tableau Présence (style test3.pdf : 31 jours x 6 techniciens) ---
  const theadTechs = techs.map((t) => `<th>${esc(t)}</th>`).join("");
  const tableRows = days.map((ds) => {
    const d = parseLocal(ds), dow = d.getDay();
    const dayLabel = `${WD_LONG[dow]} ${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`;
    const hol = feries[ds];
    const isSun = dow === 0;

    let rowCls = isSun ? ' class="row-sunday"' : hol ? ' class="row-holiday"' : "";
    const cells = techs.map((tech) => {
      const ent = effectiveEntries(docs[`${ds}__${tech}`], hol, ds, tech);
      const c = gridCellContent(ent, hol, ds, tech);
      return `<td class="${c.cls}">${esc(c.text)}</td>`;
    }).join("");

    return `<tr${rowCls}><td class="cell-day">${dayLabel}</td>${cells}</tr>`;
  }).join("");

  // --- PAGE 2 : 1. DÉTAIL DES DÉPLACEMENTS (PANIERS) POUR TOUTE L'ÉQUIPE (3 colonnes compactes) ---
  const deplacementBlocks = sums.map((s) => {
    const lines = days.map((ds) => {
      const ent = effectiveEntries(docs[`${ds}__${s.tech}`], feries[ds], ds, s.tech), di = deplacementInfo(ent);
      if (!di.deplacement) return "";
      const what = di.clients.map((c) => `${esc(c.nom)} (${fmtH(c.heures)} h)`).join(" + ") + (di.atelier ? ` + atelier ${fmtH(di.atelier)} h` : "");
      return `<tr><td class="l">${WD_FULL[parseLocal(ds).getDay()]} ${fmtDate(ds)}</td><td class="l">${what}</td><td>${fmtH(di.clientHeures)} h</td></tr>`;
    }).filter(Boolean);
    return lines.length ? `<div class="rp-tech-block"><h3>${esc(s.tech)} : ${lines.length} déplacement(s)</h3><table class="depl-table"><thead><tr><th class="l" style="width:34%">Date</th><th class="l">Client(s)</th><th style="width:14%">Heures</th></tr></thead><tbody>${lines.join("")}</tbody></table></div>` : "";
  }).join("") || '<p style="font-size:8px;color:#64748b;font-style:italic">Aucun déplacement enregistré ce mois-ci.</p>';

  // --- PAGE 3 : 2. CHANTIERS / N° FI & 3. RÉCAPITULATIF ÉQUIPE + SIGNATURES ---
  const ch = chantierSummary(list);
  const chRows = ch.map((r) => {
    const cleanLabel = r.label.replace(/\s*\[Aff\.[^\]]*\]\s*$/, "");
    let aff = r.affaire || "";
    const matchedFIs = historique.filter((h) => {
      if (!h.numero_fisav) return false;
      if (r.fisavs.includes(h.numero_fisav)) return true;
      if (r.intvIds.length && Array.isArray(h.interventions_ids) && h.interventions_ids.some((id) => r.intvIds.includes(id))) return true;
      if (aff && h.numero_affaire && String(h.numero_affaire).trim().toLowerCase() === aff.toLowerCase()) return true;
      return false;
    });
    if (!aff) {
      const fWithAff = matchedFIs.find((h) => h.numero_affaire);
      if (fWithAff) aff = String(fWithAff.numero_affaire).trim();
    }
    const fiList = [...new Set([...r.fisavs, ...matchedFIs.map((h) => h.numero_fisav)].filter(Boolean))];
    const fiHtml = fiList.length ? `<span style="color:#166534;font-weight:700">${esc(fiList.join(", "))}</span>` : '<span style="color:#94a3b8">—</span>';
    const affHtml = aff ? `<b>${esc(aff)}</b>` : '<span style="color:#94a3b8">—</span>';
    const techListStr = Object.entries(r.byTech).sort((x, y) => y[1] - x[1]).map(([n, h]) => `${esc(n)} (${fmtH(h)} h)`).join(" · ");
    return `<tr><td class="l">${esc(cleanLabel)}</td><td>${affHtml}</td><td>${fiHtml}</td><td><b>${fmtH(r.total)} h</b></td><td>${r.days}</td><td class="l">${techListStr}</td></tr>`;
  }).join("");

  const recapRows = sums.map((s) => {
    const coursNote = (s.tech && isStudyTech(s.tech)) ? ' <small style="color:#0d9488">(Cours)</small>' : "";
    return `<tr><td class="l"><b>${esc(s.tech)}</b></td><td>${fmtH(s.joursTrav)} j</td><td>${fmtH(s.joursNormaux)} j</td><td><b>${s.deplacements}</b></td><td>${fmtH(s.worked)} h</td><td>${s.abs ? absDays(s.abs) + " j" : "0"}${coursNote}</td></tr>`;
  }).join("");

  return `${RP_CSS}<div class="rp">
<!-- FEUILLE 1 : TABLEAU OFFICIEL CONFORME COMPTABILITÉ (STYLE TEST3) -->
<div class="rp-page1">
  <div>
    <div class="rp-banner">
      <div class="rp-banner-left"><h1>A2CIM — Relevé Mensuel de Présence &amp; Affectations</h1><p>Feuille d'émargement officielle de l'équipe technique · Conforme comptabilité</p></div>
      <div class="rp-banner-right"><div class="rp-period">${esc(monthLabel)}</div><div>Page 1 / 3 · Édité le ${new Date().toLocaleDateString("fr-FR")}</div></div>
    </div>
    <table class="pt-grid">
      <thead>
        <tr>
          <th class="col-jours">Jours</th>
          ${theadTechs}
        </tr>
      </thead>
      <tbody>
        ${tableRows}
      </tbody>
    </table>
  </div>
  <div class="rp-legend-line">
    <span><b>Légende :</b></span>
    <span><span class="rp-swatch" style="background:#fff"></span><b>Client</b> = Chantier extérieur</span>
    <span><span class="rp-swatch" style="background:#f8fafc"></span><b>Atelier</b> = Maintenance interne</span>
    <span><span class="rp-swatch" style="background:#c6e0b4"></span><b>Férié</b> = Férié chômé</span>
    <span><span class="rp-swatch" style="background:#ccfbf1"></span><b>COURS</b> = Études samedi</span>
    <span><span class="rp-swatch" style="background:#fee2e2"></span><b>MALADE</b> = Arrêt maladie</span>
    <span><span class="rp-swatch" style="background:#fef3c7"></span><b>Congé / Récup</b></span>
    <span><span class="rp-swatch" style="background:#475569"></span><b>Dimanche</b> = Repos</span>
  </div>
</div>

<!-- FEUILLE 2 : 1. TOUS LES DÉPLACEMENTS SUR UNE SEULE PAGE EN 3 COLONNES COMPACTES -->
<div class="rp-page2">
  <div class="rp-banner">
    <div class="rp-banner-left"><h1>A2CIM — 1. Détail des Déplacements par Technicien (Paniers Repas)</h1><p>Relevé exhaustif des jours avec panier repas · Règle : plus de 4 h chez un client ou 2 clients dans la journée</p></div>
    <div class="rp-banner-right"><div class="rp-period">${esc(monthLabel)}</div><div>Page 2 / 3 · Total : ${T.deplacements} déplacement(s)</div></div>
  </div>
  <div class="rp-depl-grid">
    ${deplacementBlocks}
  </div>
</div>

<!-- FEUILLE 3 : 2. CHANTIERS / N° FI & 3. RÉCAPITULATIF PAR TECHNICIEN + VISAS -->
<div class="rp-page3">
  <div>
    <div class="rp-banner">
      <div class="rp-banner-left"><h1>A2CIM — Synthèse des Chantiers &amp; Récapitulatif Mensuel</h1><p>Heures par client / chantier, N° d'affaire Sage, fiches validées et récapitulatif comptable</p></div>
      <div class="rp-banner-right"><div class="rp-period">${esc(monthLabel)}</div><div>Page 3 / 3 · Direction Technique</div></div>
    </div>

    <div class="rp-kpis">
      <div class="rp-kpi"><div class="k-lbl">Jours travaillés</div><div class="k-val">${fmtH(T.joursTrav)} j</div></div>
      <div class="rp-kpi"><div class="k-lbl">Jours normaux (atelier)</div><div class="k-val">${fmtH(T.joursNormaux)} j</div></div>
      <div class="rp-kpi k-depl"><div class="k-lbl">Déplacements (Paniers)</div><div class="k-val">${T.deplacements}</div></div>
      <div class="rp-kpi"><div class="k-lbl">Total heures</div><div class="k-val">${fmtH(T.worked)} h</div></div>
      <div class="rp-kpi k-abs"><div class="k-lbl">Absences</div><div class="k-val">${absDays(T.abs)} j</div></div>
    </div>

    <h2>2. Heures par Client / Chantier, N° d'Affaire &amp; N° FI Validées</h2>
    <table class="main-sub">
      <thead><tr><th class="l">Client · Chantier</th><th style="width:16%">N° Affaire</th><th style="width:16%">N° FI (Validé)</th><th style="width:10%">Heures</th><th style="width:8%">Jours</th><th class="l" style="width:28%">Techniciens</th></tr></thead>
      <tbody>${chRows || '<tr><td colspan="6" class="l" style="font-style:italic;color:#64748b">Aucun chantier externe ce mois-ci.</td></tr>'}</tbody>
    </table>

    <h2>3. Récapitulatif par Technicien</h2>
    <table class="main-sub">
      <thead><tr><th class="l" style="width:22%">Technicien</th><th>Jours travaillés</th><th>dont jours normaux (atelier)</th><th>Déplacements (Paniers)</th><th>Heures travaillées</th><th>Absences (jours)</th></tr></thead>
      <tbody>${recapRows}</tbody>
      <tfoot><tr><th class="l">TOTAL ÉQUIPE</th><th>${fmtH(T.joursTrav)} j</th><th>${fmtH(T.joursNormaux)} j</th><th>${T.deplacements}</th><th>${fmtH(T.worked)} h</th><th>${absDays(T.abs)} j</th></tr></tfoot>
    </table>
  </div>

  <table class="sig-box">
    <tr>
      <td><b>Établi par : Service SAV A2CIM</b><br><span style="font-size:7.5px;color:#64748b">Date : ${new Date().toLocaleDateString("fr-FR")}</span></td>
      <td><b>Visa Comptabilité / Direction</b><br><span style="font-size:7.5px;color:#64748b">Date :</span></td>
    </tr>
  </table>
</div>
</div>`;
}

// To-do : tri, filtre, compteurs
const tsMs = (x) => (x && typeof x.toMillis === "function" ? x.toMillis() : 0);
function todoFilter(list, o) {
  const q = (o.q || "").trim().toLowerCase();
  return list.filter((t) => {
    if (o.tech && o.tech !== "ALL" && !(t.techs || []).includes(o.tech)) return false;
    if (o.status === "Ouvert" && t.statut === "Terminé") return false;
    if (o.status === "Terminé" && t.statut !== "Terminé") return false;
    return !q || [t.titre, t.detail, t.client, t.machine].some((v) => String(v == null ? "" : v).toLowerCase().includes(q));
  });
}
function todoSort(list) {
  return list.slice().sort((x, y) => {
    const dx = x.statut === "Terminé", dy = y.statut === "Terminé";
    if (dx !== dy) return dx ? 1 : -1;
    if (dx) return tsMs(y.termine_le) - tsMs(x.termine_le);
    const ux = x.priorite === "Urgente" ? 0 : 1, uy = y.priorite === "Urgente" ? 0 : 1;
    if (ux !== uy) return ux - uy;
    const ex = x.echeance || "9999-99-99", ey = y.echeance || "9999-99-99";
    return ex.localeCompare(ey) || tsMs(y.cree_le) - tsMs(x.cree_le);
  });
}
// </PURE5>

// ---------- To-do list ----------
let todoList = [];
let todoTech = isDirecteur ? "ALL" : myTech || nomEquipe(ls.get("gmao_todo_tech")) || "ALL";
let todoStatus = "Ouvert";
let todoSearch = "";

if (isStaff) {
  onSnapshot(collection(db, "taches"), (snap) => {
    todoList = snap.docs.map((d) => { const t=d.data(); return {...t,techs:(t.techs || []).map(nomEquipe),id:d.id}; });
    renderTodo(); updateBadges();
  }, onListenError("taches"));
}

function todoOpenCount() {
  return todoList.filter((t) => t.statut !== "Terminé" && (!myTech || (t.techs || []).includes(myTech))).length;
}

function todoCardHTML(t) {
  const done = t.statut === "Terminé", today = localDateStr();
  const late = !done && t.echeance && t.echeance < today;
  const chips = (t.techs || []).map((n) => `<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-600 uppercase">${esc(n)}</span>`).join(" ");
  const urgent = !done && t.priorite === "Urgente" ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-red-100 text-red-700 uppercase">Urgente</span>' : "";
  const due = t.echeance ? `<span class="text-[10px] font-bold px-2 py-0.5 rounded ${late ? "bg-red-100 text-red-700" : "bg-blue-50 text-blue-700"}"><i class="fa-solid fa-calendar-day mr-1"></i>${esc(fmtDate(t.echeance))}${late ? " · en retard" : ""}</span>` : "";
  const where = t.client ? `<p class="text-xs text-slate-500 mt-1 truncate"><i class="fa-solid fa-building mr-1"></i>${esc(t.client)}${t.machine ? " · " + esc(t.machine) : ""}</p>` : "";
  const when = tsMs(t.termine_le) ? new Date(tsMs(t.termine_le)).toLocaleDateString("fr-FR") : "";
  const doneInfo = done ? `<p class="text-[11px] text-green-700 mt-1"><i class="fa-solid fa-check mr-1"></i>Terminée${when ? " le " + esc(when) : ""}${t.termine_par ? " par " + esc(t.termine_par) : ""}</p>` : "";
  const toggleBtn = isAdmin
    ? `<button data-act="todo-toggle" data-id="${esc(t.id)}" title="${done ? "Rouvrir" : "Marquer comme terminée"}" class="shrink-0 w-8 h-8 rounded-full border-2 flex items-center justify-center ${done ? "bg-green-500 border-green-500 text-white" : "border-slate-300 text-transparent hover:border-green-500 hover:text-green-500"}"><i class="fa-solid fa-check"></i></button>`
    : `<div class="shrink-0 w-8 h-8 rounded-full border-2 flex items-center justify-center ${done ? "bg-green-500 border-green-500 text-white" : "border-slate-200 text-transparent"}"><i class="fa-solid fa-check"></i></div>`;
  const editBtn = isAdmin ? `<button data-act="todo-edit" data-id="${esc(t.id)}" title="Modifier" class="text-slate-400 hover:text-brand-500 px-1"><i class="fa-solid fa-pen"></i></button>` : "";
  const delBtn = isAdmin ? `<button data-act="todo-del" data-id="${esc(t.id)}" title="Supprimer" class="text-slate-400 hover:text-red-500 px-1"><i class="fa-solid fa-trash-can"></i></button>` : "";
  return `<div class="bg-white rounded-xl shadow-sm border ${late ? "border-red-200" : "border-slate-100"} p-4 flex gap-3 ${done ? "opacity-70" : ""}">${toggleBtn}<div class="flex-1 min-w-0"><div class="flex items-center gap-2 flex-wrap"><p class="font-bold ${done ? "line-through text-slate-400" : "text-slate-800"} break-words">${esc(t.titre)}</p>${urgent}${due}</div>${t.detail ? `<p class="text-sm text-slate-600 whitespace-pre-line break-words mt-1">${esc(t.detail)}</p>` : ""}${where}<div class="flex flex-wrap gap-1 mt-2">${chips}</div>${doneInfo}</div><div class="shrink-0 flex flex-col gap-1.5"><button data-act="todo-notify" data-id="${esc(t.id)}" title="Prévenir le technicien (WhatsApp / Email)" class="text-brand-500 hover:text-green-600 px-1"><i class="fa-solid fa-paper-plane"></i></button>${editBtn}${delBtn}</div></div>`;
}

function renderTodo() {
  const box = $("todo-container"); if (!box) return;
  const btnNewTodo = document.querySelector('[data-act="todo-new"]');
  if (btnNewTodo) {
    btnNewTodo.disabled = btnNewTodo.hidden = !isDirecteur;
    btnNewTodo.classList.toggle("hidden", !isDirecteur);
  }
  const pill = (on, attrs, label, n) => `<button ${attrs} class="shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border ${on ? "bg-brand-500 text-white border-brand-500" : "bg-white text-slate-600 border-slate-200"}">${esc(label)} <span class="${on ? "text-blue-100" : "text-slate-400"}">${n}</span></button>`;
  const openFor = (tech) => todoFilter(todoList, { tech, status: "Ouvert", q: todoSearch }).length;
  $("todo-techs").innerHTML = pill(todoTech === "ALL", 'data-act="todo-tech" data-tech="ALL"', "Tous", openFor("ALL")) +
    TECHS.map((n) => pill(todoTech === n, `data-act="todo-tech" data-tech="${esc(n)}"`, n, openFor(n))).join("");
  const base = { tech: todoTech, q: todoSearch };
  $("todo-status").innerHTML =
    pill(todoStatus === "Ouvert", 'data-act="todo-status" data-status="Ouvert"', "Ouvertes", todoFilter(todoList, { ...base, status: "Ouvert" }).length) +
    pill(todoStatus === "Terminé", 'data-act="todo-status" data-status="Terminé"', "Terminées", todoFilter(todoList, { ...base, status: "Terminé" }).length) +
    pill(todoStatus === "ALL", 'data-act="todo-status" data-status="ALL"', "Toutes", todoFilter(todoList, { ...base, status: "ALL" }).length);
  const meSel = $("todo-me");
  if (meSel && meSel.dataset.ready !== "1") {
    meSel.innerHTML = '<option value="">— choisir —</option>' + TECHS.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    meSel.dataset.ready = "1";
  }
  if (meSel) {meSel.value=myTech;if(userRole==="tech")meSel.disabled=true;}
  const list = todoSort(todoFilter(todoList, { ...base, status: todoStatus }));
  box.innerHTML = list.length ? list.map(todoCardHTML).join("") : `<p class="text-slate-400 text-sm italic text-center py-10">${todoStatus === "Terminé" ? "Aucune tâche terminée." : "Aucune tâche ouverte. 🎉"}</p>`;
}

async function toggleTodo(id) {
  if (!isAdmin) return toast("Seul l'administrateur peut modifier le statut d'une tâche.", "error");
  const t = todoList.find((x) => x.id === id); if (!t) return;
  const done = t.statut === "Terminé";
  await safe(() => updateDoc(doc(db, "taches", id), done
    ? { statut: "Ouvert", termine_le: null, termine_par: null }
    : { statut: "Terminé", termine_le: serverTimestamp(), termine_par: currentUser.email }));
}
function deleteTodo(id) {
  if (!confirm("Supprimer cette tâche ?")) return;
  return safe(() => deleteDoc(doc(db, "taches", id)));
}

function openTodoModal(id) {
  const creation = id === null;
  if (creation && !isDirecteur) return toast("Création réservée au directeur général.", "error");
  if (!isAdmin) return toast("Modification réservée aux responsables.", "error");
  const t = creation ? null : todoList.find((x) => x.id === id);
  if (!creation && !t) return toast("Cette tâche est introuvable.", "error");
  const old = $("todoModal"); if (old) old.remove();
  const preTechs = t ? t.techs || [] : todoTech !== "ALL" ? [todoTech] : myTech ? [myTech] : [];
  const fld = "w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white", lbl = "block text-xs font-bold text-slate-600 mb-1";
  const ov = document.createElement("div");
  ov.id = "todoModal"; ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[80] px-3";
  ov.innerHTML = `<form class="bg-white rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-3 max-h-[92vh] overflow-y-auto"><h3 class="text-lg font-bold text-slate-800">${t ? "Modifier la tâche" : "Nouvelle tâche"}</h3>
    <div><label class="${lbl}">Tâche</label><input name="titre" required maxlength="160" value="${esc(t ? t.titre : "")}" class="${fld}" placeholder="Ex : commander les consommables XPR300"></div>
    <div><label class="${lbl}">Détail (facultatif)</label><textarea name="detail" rows="3" class="${fld}">${esc(t ? t.detail || "" : "")}</textarea></div>
    <div><label class="${lbl}">Technicien(s)</label><div class="grid grid-cols-2 gap-2 text-sm bg-slate-50 p-3 rounded-xl border border-slate-200">${TECHS.map((n) => `<label class="flex items-center gap-2"><input type="checkbox" name="ttech" value="${esc(n)}" ${preTechs.includes(n) ? "checked" : ""} class="w-4 h-4 rounded border-slate-300"><span>${esc(n)}</span></label>`).join("")}</div></div>
    <div class="flex gap-2"><div class="w-1/2"><label class="${lbl}">Client (facultatif)</label><select name="client" class="${fld}"><option value="">—</option>${clientsCache.map((c) => `<option value="${esc(c.nom)}"${t && t.client === c.nom ? " selected" : ""}>${esc(c.nom)}</option>`).join("")}</select></div><div class="w-1/2"><label class="${lbl}">Machine</label><select name="machine" class="${fld}"></select></div></div>
    <div class="flex gap-2"><div class="w-1/2"><label class="${lbl}">Échéance</label><input type="date" name="echeance" value="${esc(t ? t.echeance || "" : "")}" class="${fld}"></div><div class="w-1/2"><label class="${lbl}">Priorité</label><select name="priorite" class="${fld}"><option value="Normale">Normale</option><option value="Urgente"${t && t.priorite === "Urgente" ? " selected" : ""}>Urgente</option></select></div></div>
    <div class="flex gap-2 pt-1"><button type="button" data-cancel class="flex-1 py-2.5 bg-slate-100 rounded-xl text-sm font-bold">Annuler</button><button type="submit" class="flex-1 py-2.5 bg-brand-500 text-white rounded-xl text-sm font-bold">Enregistrer</button></div></form>`;
  document.body.appendChild(ov);
  const form = ov.querySelector("form"), clientSel = form.elements.client, machineSel = form.elements.machine;
  const fillMachines = (nom, selected) => {
    const ms = (clientsCache.find((c) => c.nom === nom) || { machines: [] }).machines;
    machineSel.innerHTML = '<option value="">—</option>' + ms.map((m) => `<option value="${esc(m)}"${m === selected ? " selected" : ""}>${esc(m)}</option>`).join("");
  };
  fillMachines(clientSel.value, t ? t.machine : "");
  clientSel.addEventListener("change", () => fillMachines(clientSel.value, ""));
  ov.querySelector("[data-cancel]").addEventListener("click", () => ov.remove());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form), techs = fd.getAll("ttech");
    if (techs.length === 0) return toast("Choisissez au moins un technicien.", "error");
    const payload = { titre: String(fd.get("titre")).trim(), detail: String(fd.get("detail") || "").trim(), techs, client: fd.get("client") || "", machine: fd.get("machine") || "", echeance: fd.get("echeance") || "", priorite: fd.get("priorite") || "Normale" };
    if (!payload.titre) return toast("Indiquez la tâche.", "error");
    const btn = form.querySelector('button[type="submit"]'); btn.disabled = true;
    try {
      if (t) await confirmer(updateDoc(doc(db, "taches", t.id), payload));
      else await confirmer(addDoc(collection(db, "taches"), { ...payload, statut: "Ouvert", cree_uid: currentUser.uid, cree_par: currentUser.email, cree_le: serverTimestamp() }));
      ov.remove(); toast("Tâche enregistrée.", "success");
    } catch (err) { console.error(err); toast("Enregistrement refusé : " + (err.code || err.message), "error"); btn.disabled = false; }
  });
}

if ($("todo-search")) $("todo-search").addEventListener("input", (e) => { todoSearch = e.target.value; renderTodo(); });
if ($("todo-me")) $("todo-me").addEventListener("change", (e) => {
  if(userRole==="tech")return;
  myTech = e.target.value; ls.set("gmao_my_tech_"+currentUser.uid, myTech);
  if (myTech) { todoTech = myTech; ls.set("gmao_todo_tech", todoTech); }
  renderTodo(); updateBadges();
});

// ---------- Présence & chantiers ----------
let ptMonth = localDateStr().slice(0, 7), ptTab = "presence";
let ptDocs = {}, ptDocList = [], ptFeries = {}, ptClotures = {}, appSettings = { compta_email: "compta@a2cim.net", etudes_samedi: [] };
let ptUnsub = null, ptFeriesUnsub = null, ptCloturesUnsub = null;
if (isStaff) {
  onSnapshot(doc(db, "settings", "general"), (snap) => {
    appSettings = { compta_email: "compta@a2cim.net", etudes_samedi: [], ...snap.data() };
    pro68?.equipe(appSettings.equipe68);
    renderPointage();
  }, onListenError("paramètres"));
}

const PT_CLS = { holiday: "bg-violet-100 text-violet-700", etudes: "bg-teal-100 text-teal-800", missing: "bg-amber-50 text-amber-500", weekend: "bg-slate-100 text-slate-300", empty: "text-slate-300", absent: "bg-red-100 text-red-700", mixed: "bg-orange-100 text-orange-800", full: "bg-green-100 text-green-800", part: "bg-yellow-100 text-yellow-800", over: "bg-blue-100 text-blue-800" };
const WD = ["D", "L", "M", "M", "J", "V", "S"];

function subscribePointage() {
  if (ptUnsub) ptUnsub();
  const moisDemande = ptMonth;
  ptDocs = {}; ptDocList = [];
  const days = monthDays(ptMonth);
  ptUnsub = onSnapshot(query(collection(db, "pointage"), where("date", ">=", days[0]), where("date", "<=", days[days.length - 1])), (snap) => {
    if (moisDemande !== ptMonth) return;
    ptDocList = snap.docs.map((d) => { const jour=d.data(); return {...jour,tech:nomEquipe(jour.tech),id:d.id}; });
    ptDocs = {}; ptDocList.forEach((d) => { ptDocs[`${d.date}__${d.tech}`] = d; });
    renderPointage();
  }, onListenError("pointage"));
  renderPointage();
}
function loadPointage() {
  if (!ptFeriesUnsub) {
    ptFeriesUnsub = onSnapshot(collection(db, "feries"), (snap) => {
      ptFeries = {}; snap.forEach((d) => { const x = d.data(); ptFeries[x.date || d.id] = x; }); renderPointage();
    }, onListenError("feries"));
  }
  if (!ptCloturesUnsub) {
    ptCloturesUnsub = onSnapshot(collection(db, "clotures_pointage"), (snap) => {
      ptClotures = {}; snap.forEach((d) => { ptClotures[d.id] = d.data(); }); renderPointage();
    }, onListenError("clotures"));
  }
  if (!ptUnsub) subscribePointage(); else renderPointage();
}

function presenceHTML(techs, days, docs, feries, today) {
  const head = days.map((ds) => {
    const d = parseLocal(ds), hol = feries[ds];
    const cls = hol ? "bg-violet-100 text-violet-700" : isSunday(ds) ? "bg-slate-100 text-slate-400" : isSaturday(ds) ? "bg-blue-50/70 text-blue-700" : "bg-slate-50 text-slate-600";
    return `<th class="p-0"><button data-act="pt-holiday" data-date="${ds}" class="w-9 h-10 font-bold text-[11px] ${cls}${ds === today ? " ring-2 ring-inset ring-brand-500" : ""}" title="${esc(hol ? hol.libelle || "Jour férié" : "")}">${d.getDate()}<br><span class="text-[9px] font-semibold">${WD[d.getDay()]}</span></button></th>`;
  }).join("");
  const body = techs.map((tech) => {
    const s = techSummary(tech, days, docs, feries, today);
    const cells = days.map((ds) => {
      const c = cellInfo(docs[`${ds}__${tech}`], feries[ds], ds, today, tech);
      return `<td class="p-0"><button data-act="pt-cell" data-tech="${esc(tech)}" data-date="${ds}" class="w-9 h-9 text-[11px] font-bold ${PT_CLS[c.cls]}" title="${esc(c.title)}">${esc(c.text)}${c.depl ? '<sup class="text-[8px] text-violet-700">D</sup>' : ""}</button></td>`;
    }).join("");
    const absTitle = Object.entries(s.motifs).map(([m, h]) => `${m} : ${fmtH(h)} h`).join("\n");
    const fillBtn = (isAdmin && !ptClotures[ptMonth]) ? `<button type="button" data-act="pt-fill-atelier" data-tech="${esc(tech)}" title="Remplir tous les jours ouvrés vides (lun–ven) en 8 h Atelier" class="ml-2 px-1.5 py-0.5 text-[10px] font-bold rounded bg-slate-100 hover:bg-brand-100 text-slate-500 hover:text-brand-700 transition-colors"><i class="fa-solid fa-wand-magic-sparkles"></i></button>` : "";
    return `<tr class="border-t border-slate-100"><th class="sticky left-0 z-10 bg-white text-left px-3 py-2 font-bold text-slate-700 whitespace-nowrap"><span class="inline-flex items-center">${esc(tech)}${fillBtn}</span></th>${cells}<td class="px-3 text-center font-bold text-slate-800 whitespace-nowrap">${fmtH(s.worked)} h</td><td class="px-3 text-center whitespace-nowrap ${s.deplacements ? "text-violet-700 font-bold" : "text-slate-300"}" title="Jours avec déplacement (panier)">${s.deplacements || "·"}</td><td class="px-3 text-center text-red-700 whitespace-nowrap" title="${esc(absTitle)}">${s.abs ? fmtH(q4(s.abs / HEURES_JOUR)) + " j" : "·"}</td><td class="px-3 text-center whitespace-nowrap ${s.missing ? "text-amber-600 font-bold" : "text-slate-300"}">${s.missing || "·"}</td></tr>`;
  }).join("");
  const foot = days.map((ds) => {
    const tot = techs.reduce((n, tech) => n + dayTotals(effectiveEntries(docs[`${ds}__${tech}`], feries[ds], ds, tech)).worked, 0);
    return `<td class="text-center text-[10px] font-bold text-slate-500 py-2">${tot ? fmtH(tot) : ""}</td>`;
  }).join("");
  const legend = [["full", "Journée complète"], ["part", "Journée partielle"], ["over", "Heures sup."], ["mixed", "Travail + absence"], ["absent", "Absence"], ["holiday", "Jour férié"], ["etudes", "Études (E)"], ["missing", "À compléter"]]
    .map(([k, l]) => `<span class="inline-flex items-center gap-1 text-[11px] text-slate-600"><span class="inline-block w-4 h-4 rounded ${PT_CLS[k]} border border-slate-200"></span>${l}</span>`).join(" ")
    + ' <span class="inline-flex items-center gap-1 text-[11px] text-slate-600"><b class="text-violet-700">D</b> Déplacement (panier)</span>';
  return `<div class="bg-white rounded-2xl shadow-sm border border-slate-100 overflow-x-auto custom-scroll"><table class="text-xs border-collapse min-w-full"><thead><tr><th class="sticky left-0 z-10 bg-slate-50 text-left px-3 py-2 text-slate-500">Technicien</th>${head}<th class="px-3 text-slate-500 whitespace-nowrap">Total</th><th class="px-3 text-violet-700 whitespace-nowrap">Dépl.</th><th class="px-3 text-slate-500 whitespace-nowrap">Absences</th><th class="px-3 text-slate-500 whitespace-nowrap">À compléter</th></tr></thead><tbody>${body}</tbody><tfoot><tr class="border-t-2 border-slate-200"><th class="sticky left-0 bg-slate-50 text-left px-3 py-2 text-slate-500">Total jour (h)</th>${foot}<td></td><td></td><td></td><td></td></tr></tfoot></table></div><div class="flex flex-wrap gap-x-4 gap-y-2 mt-3 px-1">${legend}</div><p class="text-xs text-slate-500 mt-2 px-1"><b class="text-violet-700">Déplacement</b> (panier) : plus d'une demi-journée (plus de ${fmtH(HEURES_JOUR / 2)} h) chez un client, ou 2 clients ou plus dans la journée. L'atelier seul compte comme journée normale.</p><p class="text-xs text-slate-400 mt-1 px-1">Samedi (9h–12h) : pré-rempli automatiquement à 3 h (Atelier) pour toute l'équipe. Touchez une case pour modifier (absence, travail continu ou 0 h).</p>`;
}

function chantiersHTML(list) {
  const rows = chantierSummary(list);
  if (!rows.length) return '<p class="text-slate-400 text-sm italic text-center py-10">Aucune heure de chantier saisie ce mois-ci.</p>';
  const total = rows.reduce((n, r) => n + r.total, 0);
  return `<p class="text-sm text-slate-500 mb-3">${rows.length} chantier(s) · <b>${fmtH(total)} h</b> au total</p><div class="space-y-3">${rows.map((r) => `<div class="bg-white rounded-xl shadow-sm border border-slate-100 p-4"><div class="flex items-start justify-between gap-3"><p class="font-bold text-slate-800 break-words">${esc(r.label)}</p><span class="shrink-0 text-lg font-bold text-brand-600">${fmtH(r.total)} h</span></div><p class="text-xs text-slate-500 mt-1">${r.days} jour(s) d'intervention</p><div class="flex flex-wrap gap-1 mt-2">${Object.entries(r.byTech).sort((x, y) => y[1] - x[1]).map(([n, h]) => `<span class="text-[11px] font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-700">${esc(n)} ${fmtH(h)} h</span>`).join("")}</div></div>`).join("")}</div>`;
}

function renderPointage() {
  const box = $("pt-container"); if (!box) return;
  const [y, m] = ptMonth.split("-").map(Number);
  if ($("pt-month")) $("pt-month").textContent = new Date(y, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  if ($("pt-tabs")) $("pt-tabs").innerHTML = [["presence", "Présence"], ["chantiers", "Chantiers"]].map(([k, l]) =>
    `<button data-act="pt-tab" data-tab="${k}" class="px-4 py-1.5 rounded-full text-xs font-bold border ${ptTab === k ? "bg-brand-500 text-white border-brand-500" : "bg-white text-slate-600 border-slate-200"}">${l}</button>`).join("");
  const ptAdminActions = document.querySelectorAll('[data-act="pt-holiday-btn"], [data-act="pt-sync"], [data-act="pt-compta"]');
  ptAdminActions.forEach((el) => el.classList.toggle("hidden", !isAdmin));
  const lockEl = $("pt-lock-badge");
  const cl = ptClotures[ptMonth];
  if (lockEl) {
    if (cl) {
      lockEl.className = "flex items-center gap-2 text-xs font-bold bg-green-50 text-green-800 border border-green-200 px-3 py-1 rounded-full";
      lockEl.innerHTML = `<i class="fa-solid fa-lock"></i> Mois clôturé (${esc(cl.valide_par || "")})` + (isAdmin ? ` <button type="button" data-act="pt-unlock" class="underline text-red-600 ml-1">Déverrouiller</button>` : "");
    } else {
      lockEl.className = "hidden"; lockEl.innerHTML = "";
    }
  }
  const days = monthDays(ptMonth);
  box.innerHTML = ptTab === "chantiers" ? chantiersHTML(effectiveMonthList(TECHS, days, ptDocs, ptFeries)) : presenceHTML(TECHS, days, ptDocs, ptFeries, localDateStr());
}

function openDayModal(tech, ds) {
  const old = $("ptDayModal"); if (old) old.remove();
  const ym = String(ds || "").slice(0, 7);
  const locked = !!ptClotures[ym];
  const canEdit = isAdmin && !locked;
  const ex = ptDocs[`${ds}__${tech}`], hol = ptFeries[ds];
  const toRow = (e) => e.type === "absence" ? { type: "absence", motif: e.motif || "Congé payé", heures: e.heures }
    : isAtelierEntry(e) ? { type: "atelier", heures: e.heures }
    : { type: "chantier", client: clientOf(e), detail: e.detail != null ? e.detail : String(e.chantier || "").replace(/\s*\[Aff\.[^\]]*\]\s*$/, "").split(" · ").slice(1).join(" · "), affaire: e.affaire || "", heures: e.heures, sourceId: e.sourceId || "", statut: e.statut || "confirme", interventionId: e.interventionId || "", fisav: e.fisav || "" };
  const sat = isSaturday(ds), studySat = isStudySaturday(ds, hol, tech), refH = dayRefHours(ds);
  let rows = ex && Array.isArray(ex.entrees) ? ex.entrees.map(toRow) : (sat && !hol && !studySat ? [{ type: "atelier", heures: HEURES_SAMEDI }] : []);
  const fld = "px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white", half = HEURES_JOUR / 2;
  const machinesOf = (nom) => ((clientsCache.find((c) => c.nom.toLowerCase() === String(nom || "").trim().toLowerCase()) || { machines: [] }).machines || []).map((mm) => `<option value="${esc(mm)}"></option>`).join("");
  const ov = document.createElement("div");
  ov.id = "ptDayModal"; ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[80] px-3";

  const addButtonsHTML = canEdit
    ? `<div class="px-4 pb-2 flex flex-wrap gap-2"><button data-pt="add-client" class="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold rounded-lg">+ Chez un client</button><button data-pt="add-atelier" class="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg">+ Atelier</button><button data-pt="add-abs" class="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold rounded-lg">+ Absence</button><button data-pt="set-holiday" class="px-3 py-1.5 bg-violet-100 hover:bg-violet-200 text-violet-800 text-xs font-bold rounded-lg"><i class="fa-solid fa-calendar-xmark mr-1"></i>${hol ? "Modifier / Retirer férié" : "Jour férié (toute l'équipe)"}</button></div>`
    : "";

  const footerHTML = !isAdmin
    ? `<div class="p-3 bg-slate-50 border-t text-center text-xs text-slate-500 font-medium"><i class="fa-solid fa-lock mr-1"></i> Mode consultation — Seul l'administrateur peut modifier la présence.</div><div class="p-4 border-t flex gap-2 bg-slate-50 rounded-b-2xl"><button data-pt="cancel" class="flex-1 py-2.5 bg-slate-200 hover:bg-slate-300 rounded-xl text-sm font-bold">Fermer</button></div>`
    : locked
    ? `<div class="px-4 py-2 bg-amber-50 border-t border-amber-200 text-xs font-bold text-amber-800"><i class="fa-solid fa-lock mr-1"></i>Mois clôturé et transmis à la compta (lecture seule).</div><div class="p-4 border-t flex gap-2 bg-slate-50 rounded-b-2xl"><button data-pt="cancel" class="flex-1 py-2.5 bg-slate-200 rounded-xl text-sm font-bold">Fermer</button></div>`
    : `<div class="p-4 border-t flex gap-2 bg-slate-50 rounded-b-2xl"><button data-pt="cancel" class="flex-1 py-2.5 bg-slate-100 hover:bg-slate-200 rounded-xl text-sm font-bold">Fermer</button><button data-pt="save" class="flex-1 py-2.5 bg-brand-500 hover:bg-brand-600 text-white rounded-xl text-sm font-bold shadow-sm"><i class="fa-solid fa-check mr-1"></i> Enregistrer &amp; Jour suivant</button></div>`;

  ov.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl max-w-lg w-full max-h-[92vh] flex flex-col"><div class="px-5 py-4 border-b bg-slate-50 rounded-t-2xl flex justify-between items-start"><div class="min-w-0"><h3 class="text-lg font-bold text-slate-800">${esc(tech)}</h3><p class="text-sm text-slate-500">${esc(fmtDate(ds))}${hol ? ` · <span class="text-violet-700 font-bold">Jour férié : ${esc(hol.libelle || "")}</span>` : studySat ? ' · <span class="text-teal-700 font-bold">Samedi — Études / Formation (E)</span>' : sat ? ' · <span class="text-blue-700 font-bold">Samedi (9h–12h : 3 h par défaut)</span>' : ""}</p></div><button type="button" data-pt="cancel" class="text-slate-400 hover:bg-slate-200 w-8 h-8 rounded-full flex items-center justify-center shrink-0"><i class="fa-solid fa-xmark text-lg"></i></button></div>
    <div id="ptRows" class="p-4 overflow-y-auto space-y-3 flex-1"></div>
    <datalist id="ptClients">${clientsCache.map((c) => `<option value="${esc(c.nom)}"></option>`).join("")}</datalist>
    ${addButtonsHTML}
    <p id="ptTotal" class="px-5 text-xs font-bold text-slate-600"></p><p id="ptDepl" class="px-5 pb-2 text-xs font-bold"></p>
    ${footerHTML}</div>`;
  document.body.appendChild(ov);

  const asEntries = () => rows.filter((r) => Number(r.heures) > 0).map((r) =>
    r.type === "absence" ? { type: "absence", motif: r.motif, heures: Number(r.heures) }
    : r.type === "atelier" ? { type: "atelier", heures: Number(r.heures) }
    : { type: "chantier", client: String(r.client || "").trim(), heures: Number(r.heures) });
  const updateTotal = () => {
    const ent = asEntries(), t = dayTotals(ent), tot = t.worked + t.abs, di = deplacementInfo(ent);
    const el = $("ptTotal");
    el.className = "px-5 text-xs font-bold " + (tot > 24 ? "text-red-600" : tot > 12 ? "text-amber-600" : "text-slate-600");
    el.textContent = rows.length ? `Total : ${fmtH(t.worked)} h travaillées` + (t.abs ? ` + ${fmtH(t.abs)} h d'absence` : "") + (tot > 12 ? "  (vérifiez : journée très longue)" : "") : (hol ? "Jour férié pour toute l'équipe (F). Ajoutez une ligne uniquement si ce technicien a travaillé." : studySat ? "Samedi en Études / Formation (E) : 0 h comptée, aucune absence. Ajoutez une ligne uniquement si ce technicien a travaillé." : "Ajoutez une ligne : chez un client, atelier ou absence.");
    const d = $("ptDepl");
    if (t.worked > 0) { d.className = "px-5 pb-2 text-xs font-bold " + (di.deplacement ? "text-violet-700" : "text-slate-500"); d.textContent = di.deplacement ? `Déplacement (panier) : OUI, ${di.reason}` : "Déplacement : non, journée normale"; }
    else { d.textContent = ""; }
  };
  const remaining = () => { const t = dayTotals(asEntries()); return Math.max(0.5, refH - t.worked - t.abs); };
  const drawRows = () => {
    if (!canEdit) {
      if (rows.length === 0) {
        $("ptRows").innerHTML = `<p class="text-slate-400 text-sm italic text-center py-6">${hol ? "Jour férié (F) : aucun travail." : studySat ? "Samedi en Études / Formation (E)." : isSunday(ds) ? "Dimanche : repos." : "Aucune entrée saisie pour ce jour."}</p>`;
      } else {
        $("ptRows").innerHTML = rows.map((r) => {
          let middle = "";
          if (r.type === "absence") middle = `<span class="flex-1 text-sm font-bold text-red-700">Absence (${esc(r.motif || "Congé payé")})</span>`;
          else if (r.type === "atelier") middle = `<span class="flex-1 text-sm font-bold text-slate-700">Atelier (journée normale)</span>`;
          else {
            middle = `<div class="flex-1 min-w-0"><span class="block text-sm font-bold text-brand-900">${esc(r.client || "")}</span>${r.detail ? `<span class="block text-xs text-slate-500">${esc(r.detail)}</span>` : ""}${r.affaire ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-800">Aff. ${esc(r.affaire)}</span>` : ""}</div>`;
          }
          const syncTag = r.sourceId ? (r.statut === "estime" ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800">Estimé</span>' : '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-green-100 text-green-800">Confirmé</span>') : "";
          return `<div class="border border-slate-200 rounded-xl p-3 bg-slate-50 flex items-center justify-between gap-3"><div class="flex-1 min-w-0">${middle}</div><div class="flex items-center gap-2 shrink-0"><span class="text-sm font-bold text-slate-800">${esc(r.heures)} h</span>${syncTag}</div></div>`;
        }).join("");
      }
      updateTotal();
      return;
    }

    $("ptRows").innerHTML = rows.map((r, i) => {
      const sel = `<select data-f="type" class="${fld} w-1/3"><option value="chantier"${r.type === "chantier" ? " selected" : ""}>Client</option><option value="atelier"${r.type === "atelier" ? " selected" : ""}>Atelier</option><option value="absence"${r.type === "absence" ? " selected" : ""}>Absence</option></select>`;
      let middle = "", extra = "";
      if (r.type === "absence") middle = `<select data-f="motif" class="${fld} flex-1">${ABSENCE_MOTIFS.map((mo) => `<option${(r.motif || "Congé payé") === mo ? " selected" : ""}>${esc(mo)}</option>`).join("")}</select>`;
      else if (r.type === "atelier") middle = '<span class="flex-1 text-sm text-slate-500 py-2">Atelier : journée normale</span>';
      else {
        middle = `<input data-f="client" list="ptClients" placeholder="Nom du client" value="${esc(r.client || "")}" class="${fld} flex-1 min-w-0">`;
        extra = `<div class="flex gap-2"><input data-f="detail" list="ptDet${i}" placeholder="Machine / chantier (facultatif)" value="${esc(r.detail || "")}" class="${fld} flex-1 min-w-0"><input data-f="affaire" placeholder="N° Affaire" value="${esc(r.affaire || "")}" class="${fld} w-1/3 min-w-0"></div><datalist id="ptDet${i}">${machinesOf(r.client)}</datalist>`;
      }
      const syncTag = r.sourceId ? (r.statut === "estime" ? '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800">Estimé</span>' : '<span class="text-[10px] font-bold px-2 py-0.5 rounded bg-green-100 text-green-800">Confirmé</span>') : "";
      return `<div class="border border-slate-200 rounded-xl p-3 space-y-2" data-i="${i}"><div class="flex gap-2">${sel}${middle}</div>${extra}<div class="flex items-center gap-2"><label class="text-xs font-bold text-slate-600">Heures</label><input data-f="heures" type="number" min="0" max="24" step="0.5" value="${esc(r.heures)}" class="${fld} w-24"><span class="text-xs text-slate-400">${sat ? `Samedi = ${HEURES_SAMEDI} h` : `½ journée = ${half} h`}</span>${syncTag}<button data-pt="rm" class="ml-auto text-red-500 text-xs font-bold">Retirer</button></div></div>`;
    }).join("");
    updateTotal();
  };
  drawRows();

  ov.addEventListener("input", (e) => {
    if (!canEdit) return;
    const row = e.target.closest("[data-i]"), f = e.target.dataset && e.target.dataset.f;
    if (!row || !f) return;
    const i = Number(row.dataset.i);
    if (f === "heures") rows[i].heures = e.target.value === "" ? "" : parseFloat(e.target.value);
    else rows[i][f] = e.target.value;
    if (f === "type") {
      const v = e.target.value;
      if (v === "absence") rows[i].motif = rows[i].motif || "Congé payé";
      if (v === "chantier") { rows[i].client = rows[i].client || ""; rows[i].detail = rows[i].detail || ""; }
      drawRows();
    } else {
      if (f === "client") { const dl = row.querySelector("datalist"); if (dl) dl.innerHTML = machinesOf(e.target.value); }
      updateTotal();
    }
  });
  ov.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-pt]"); if (!b) return;
    const act = b.dataset.pt;
    if (act === "cancel") return ov.remove();
    if (!canEdit) return;
    if (act.startsWith("add-") && rows.length >= MAX_LIGNES) return toast("Maximum de 12 lignes par jour.", "error");
    if (act === "add-client") { rows.push({ type: "chantier", client: "", detail: "", affaire: "", heures: remaining(), sourceId: "" }); return drawRows(); }
    if (act === "add-atelier") { rows.push({ type: "atelier", heures: remaining() }); return drawRows(); }
    if (act === "add-abs") { rows.push({ type: "absence", motif: "Congé payé", heures: remaining() }); return drawRows(); }
    if (act === "set-holiday") { ov.remove(); return openHolidayModal(ds); }
    if (act === "rm") { rows.splice(Number(b.closest("[data-i]").dataset.i), 1); return drawRows(); }
    if (act === "save") {
      if (!isAdmin) return toast("Action réservée à l'administrateur.", "error");
      const cleaned = [], unknown = new Set();
      for (const r of rows) {
        const h = Number(r.heures);
        if (!Number.isFinite(h) || h <= 0) return toast("Corrigez ou retirez les lignes sans durée positive.", "error");
        if (r.type === "absence") cleaned.push({ type: "absence", motif: r.motif || "Congé payé", heures: h });
        else if (r.type === "atelier") cleaned.push({ type: "atelier", heures: h });
        else {
          const typed = String(r.client || "").trim();
          if (!typed) return toast("Indiquez le nom du client de chaque ligne « Client ».", "error");
          const known = clientsCache.find((c) => c.nom.toLowerCase() === typed.toLowerCase());
          const client = known ? known.nom : typed;
          if (!known) unknown.add(typed);
          const detail = String(r.detail || "").trim();
          const affaire = String(r.affaire || "").trim();
          const item = { type: "chantier", client, detail, affaire, chantier: formatChantierLabel(client, detail, affaire), heures: h, statut: "confirme" };
          if (r.sourceId) item.sourceId = r.sourceId;
          if (r.interventionId) item.interventionId = r.interventionId;
          if (r.fisav) item.fisav = r.fisav;
          cleaned.push(item);
        }
      }
      let tot;
      try { tot = verifierJour(cleaned); }
      catch (err) { return toast(err.message, "error"); }
      if (tot > 24) return toast("Plus de 24 h sur la même journée : vérifiez les heures.", "error");
      if (tot > 12 && !confirm(`${fmtH(tot)} h sur la même journée. Confirmer ?`)) return;
      if (unknown.size && !confirm(`Client absent du parc : ${[...unknown].join(", ")}.\n\nUne orthographe différente serait comptée comme un autre client (donc un déplacement). Enregistrer tel quel ?`)) return;
      b.disabled = true;
      try {
        const ref = doc(db, "pointage", idJourTech(ds, tech));
        await confirmer(runTransaction(db, async tx => {
          const snap = await tx.get(ref);
          if (cleStable(snap.data()?.entrees ?? []) !== cleStable(ex?.entrees ?? []))
            throw new Error("Cette journée a changé. Fermez et rouvrez la saisie avant de continuer.");
          tx.set(ref, { date: ds, tech:nomJour(snap,tech), entrees: cleaned, maj: serverTimestamp(), maj_par: currentUser.email });
        }));
        toast(`Journée du ${fmtDate(ds)} enregistrée.`, "success");
        ov.remove();

        // Calcul du jour ouvré suivant (saute automatiquement le dimanche vers le lundi)
        const nextD = parseLocal(ds);
        nextD.setDate(nextD.getDate() + 1);
        if (nextD.getDay() === 0) {
          nextD.setDate(nextD.getDate() + 1);
        }
        const nextDs = localDateStr(nextD);
        if (nextDs.slice(0, 7) !== ptMonth) {
          ptMonth = nextDs.slice(0, 7);
          subscribePointage();
        }
        setTimeout(() => openDayModal(tech, nextDs), 80);
      } catch (err) {
        console.error(err);
        toast("Enregistrement refusé : " + (err.code || err.message), "error");
        b.disabled = false;
      }
    }
  });
}
function openHolidayModal(ds) {
  const old = $("ptHolidayModal"); if (old) old.remove();
  const today = localDateStr();
  const defaultDate = ds || (today.startsWith(ptMonth) ? today : `${ptMonth}-01`);
  const hol = ptFeries[defaultDate];
  const monthFeries = Object.keys(ptFeries).filter((d) => d.startsWith(ptMonth)).sort();
  const listHTML = monthFeries.length
    ? `<div class="border-t pt-3 space-y-1.5"><p class="text-xs font-bold text-slate-500 uppercase">Jours fériés du mois</p>${monthFeries.map((d) => `<div class="flex items-center justify-between gap-2 bg-violet-50 border border-violet-100 rounded-lg px-3 py-1.5 text-xs"><span class="font-bold text-violet-900">${esc(fmtDate(d))} · ${esc(ptFeries[d].libelle || "Férié")}</span><button type="button" data-del-hol="${esc(d)}" class="text-red-500 hover:text-red-700 font-bold px-1" title="Retirer ce jour férié"><i class="fa-solid fa-xmark"></i></button></div>`).join("")}</div>`
    : "";
  const ov = document.createElement("div");
  ov.id = "ptHolidayModal"; ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[80] px-3 backdrop-blur-sm";
  ov.innerHTML = `<form class="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-5 space-y-3 max-h-[90vh] overflow-y-auto">
    <div class="flex items-center justify-between"><h3 class="text-lg font-bold text-slate-800"><i class="fa-solid fa-calendar-xmark text-violet-600 mr-2"></i>Jour férié</h3><button type="button" data-cancel class="text-slate-400 hover:bg-slate-100 w-8 h-8 rounded-full"><i class="fa-solid fa-xmark"></i></button></div>
    <p class="text-xs text-slate-500">Appliqué automatiquement à <b>toute l'équipe (F)</b>. Si un technicien a travaillé ce jour-là, cliquez simplement sur sa case pour saisir ses heures.</p>
    <div><label class="block text-xs font-bold text-slate-600 mb-1">Date du jour férié</label><input type="date" name="date" required value="${esc(defaultDate)}" class="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"></div>
    <div><label class="block text-xs font-bold text-slate-600 mb-1">Libellé</label><input name="libelle" required maxlength="80" value="${esc(hol ? hol.libelle || "" : "")}" placeholder="Ex : Marche Verte, Fête de l'Indépendance…" class="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"></div>
    <div class="flex gap-2 pt-1"><button type="button" data-cancel class="flex-1 py-2.5 bg-slate-100 rounded-xl text-sm font-bold">Annuler</button>${hol ? '<button type="button" data-remove class="flex-1 py-2.5 bg-red-50 text-red-600 rounded-xl text-sm font-bold">Retirer</button>' : ""}<button type="submit" class="flex-1 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-sm font-bold">${hol ? "Modifier" : "Déclarer férié"}</button></div>
    ${listHTML}
  </form>`;
  document.body.appendChild(ov);
  const form = ov.querySelector("form");
  ov.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", () => ov.remove()));
  form.elements.date.addEventListener("change", (e) => {
    const picked = e.target.value;
    if (ptFeries[picked]) form.elements.libelle.value = ptFeries[picked].libelle || "";
  });
  ov.querySelectorAll("[data-del-hol]").forEach((btn) => btn.addEventListener("click", async () => {
    const d = btn.dataset.delHol;
    if (ptClotures[d.slice(0, 7)]) return toast("Mois clôturé : déverrouillez-le d'abord.", "error");
    await safe(() => deleteDoc(doc(db, "feries", d)), "Jour férié retiré.");
    ov.remove();
  }));
  const rm = ov.querySelector("[data-remove]");
  if (rm) rm.addEventListener("click", async () => {
    const d = form.elements.date.value || defaultDate;
    if (ptClotures[d.slice(0, 7)]) return toast("Mois clôturé : déverrouillez-le d'abord.", "error");
    await safe(() => deleteDoc(doc(db, "feries", d)), "Jour férié retiré.");
    ov.remove();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const pickedDate = String(fd.get("date") || "").trim();
    const libelle = String(fd.get("libelle") || "").trim();
    if (!pickedDate || !libelle) return;
    if (ptClotures[pickedDate.slice(0, 7)]) return toast("Mois clôturé : déverrouillez-le d'abord.", "error");
    await safe(() => setDoc(doc(db, "feries", pickedDate), { date: pickedDate, libelle }), `Jour férié enregistré (${fmtDate(pickedDate)}) pour toute l'équipe.`);
    ov.remove();
  });
}


async function fillTechAtelier(tech) {
  if (!tech) return;
  if (ptClotures[ptMonth]) return toast("Mois clôturé : déverrouillez-le d'abord.", "error");
  if (!navigator.onLine) return toast("Connexion requise pour le remplissage automatique.", "error");
  const days = monthDays(ptMonth);
  const emptyDays = days.filter((ds) => {
    if (isSunday(ds) || isSaturday(ds) || ptFeries[ds]) return false;
    const d = ptDocs[`${ds}__${tech}`];
    return !(d && Array.isArray(d.entrees) && d.entrees.length > 0);
  });
  if (emptyDays.length === 0) return toast(`Tous les jours ouvrés (lun–ven) de ${tech} sont déjà remplis pour ce mois.`, "info");
  if (!confirm(`Remplir ${emptyDays.length} jour(s) ouvré(s) vide(s) de ${tech} en « ${HEURES_JOUR} h Atelier » pour ce mois ?\n\nLes jours déjà saisis, samedis, dimanches et jours fériés ne sont pas modifiés.`)) return;
  try {
    const count = await runTransaction(db, async tx => {
      const jours = await Promise.all(emptyDays.map(d => tx.get(doc(db, "pointage", idJourTech(d, tech)))));
      const feries = await Promise.all(emptyDays.map(d => tx.get(doc(db, "feries", d))));
      let n = 0;
      jours.forEach((jour, i) => {
        if (jour.data()?.entrees?.length || feries[i].exists()) return;
        tx.set(jour.ref, { date: emptyDays[i], tech:nomJour(jour,tech), entrees: [{ type: "atelier", heures: HEURES_JOUR }],
          maj: serverTimestamp(), maj_par: currentUser.email });
        n++;
      });
      return n;
    });
    toast(`${count} jour(s) rempli(s) en Atelier (${HEURES_JOUR} h) pour ${tech}.`, "success");
  } catch (err) {
    console.error("fillTechAtelier:", err);
    toast("Remplissage échoué : " + (err.code || err.message), "error");
  }
}

// PDF du mois : on remplit la zone d'impression dédiée, puis la boîte d'impression permet « Enregistrer au format PDF »
async function exportPointagePdf() {
  await chargerHistorique();
  const days = monthDays(ptMonth), today = localDateStr();
  const missing = TECHS.map((t) => [t, techSummary(t, days, ptDocs, ptFeries, today).missing]).filter((x) => x[1] > 0);
  if (missing.length && !confirm("Des jours ouvrés restent à compléter :\n" + missing.map((x) => `• ${x[0]} : ${x[1]} jour(s)`).join("\n") + "\n\nExporter le PDF quand même ?")) return;
  const host = $("print-report"); if (!host) return;
  host.innerHTML = reportHTML({ ym: ptMonth, techs: TECHS, days, docs: ptDocs, feries: ptFeries, list: effectiveMonthList(TECHS, days, ptDocs, ptFeries), today, historique: historiqueDB });
  const title = document.title;
  document.title = `Presence_${ptMonth}`;
  document.body.classList.add("print-report-mode");
  window.addEventListener("afterprint", () => { document.body.classList.remove("print-report-mode"); document.title = title; host.innerHTML = ""; }, { once: true });
  setTimeout(() => window.print(), 300);
}

function exportPointage() {
  const csv = pointageCsv(effectiveMonthList(TECHS, monthDays(ptMonth), ptDocs, ptFeries), ptFeries, ptMonth);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = `pointage-${ptMonth}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}


// ---------------------------------------------------------------------
// SYNCHRONISATION INTERVENTIONS (CURATIF / INSTALLATIONS / PRÉVENTIF CLÔTURÉ) -> PRÉSENCE
// ---------------------------------------------------------------------
function parseTechList(techStr) {
  return affectationEquipe(String(techStr || "")).split(",").map((s) => s.trim()).filter(Boolean)
    .map((n) => TECHS.find((t) => t.toLowerCase() === n.toLowerCase())).filter(Boolean);
}

async function syncPointageEntry({ date, tech, client, detail, affaire, heures, sourceId, preserveExistingHours = false, statut = "estime", interventionId = "", fisav = "" }) {
  const matchedTech = TECHS.find((t) => t.toLowerCase() === nomEquipe(String(tech || "").trim()).toLowerCase());
  if (!date || !matchedTech || !client || !sourceId) return false;
  const ym = String(date).slice(0, 7);
  if (ptClotures[ym]) {
    toast(`Mois ${ym} clôturé : présence non modifiée pour ${matchedTech}.`, "info");
    return false;
  }
  if (!navigator.onLine) {
    toast("Hors-ligne : la présence sera à synchroniser au retour du réseau (bouton Synchro interv.).", "info");
    return false;
  }
  const ref = doc(db, "pointage", idJourTech(date, matchedTech));
  try {

    const resultat = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      const entrees = snap.exists() && Array.isArray(snap.data().entrees) ? [...snap.data().entrees] : [];
      const idx = entrees.findIndex((e) => e.sourceId === sourceId);
      const hVal = Number(heures);
      if (!Number.isFinite(hVal) || hVal <= 0 || hVal > 24) throw new Error("Temps invalide pour " + matchedTech);
      const prev = idx >= 0 ? entrees[idx] : null;
      if (prev?.statut === "confirme" && statut === "estime" && prev.fisav) return false;
      const entry = {
        type: "chantier",
        client,
        detail: detail || "",
        affaire: affaire || "",
        chantier: formatChantierLabel(client, detail || "", affaire || ""),
        heures: (prev && preserveExistingHours && Number(prev.heures) > 0) ? Number(prev.heures) : hVal,
        sourceId,
        statut: (prev && prev.statut === "confirme") ? "confirme" : statut
      };
      if (interventionId || (prev && prev.interventionId)) entry.interventionId = interventionId || prev.interventionId;
      if (fisav || (prev && prev.fisav)) entry.fisav = fisav || prev.fisav;
      if (idx >= 0) entrees[idx] = entry;
      else entrees.push(entry);
      verifierJour(entrees);
      tx.set(ref, { date, tech: nomJour(snap,matchedTech), entrees, maj: serverTimestamp(), maj_par: currentUser.email });
    });
    return resultat !== false;
  } catch (err) {
    console.error("syncPointageEntry:", err);
    toast("Présence " + matchedTech + " du " + fmtDate(date) + " non synchronisée : " + (err.code || err.message), "error");
    return false;
  }
}

async function removePointageSource(date, tech, sourceId) {
  const matchedTech = TECHS.find((t) => t.toLowerCase() === nomEquipe(String(tech || "").trim()).toLowerCase());
  if (!date || !matchedTech || !sourceId || !navigator.onLine) return;
  if (ptClotures[String(date).slice(0, 7)]) return;
  const ref = doc(db, "pointage", idJourTech(date, matchedTech));
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const prev = Array.isArray(snap.data().entrees) ? snap.data().entrees : [];
      const next = prev.filter((e) => e.sourceId !== sourceId);
      if (next.length === prev.length) return;
      tx.set(ref, { date, tech: nomJour(snap,matchedTech), entrees: next, maj: serverTimestamp(), maj_par: currentUser.email });
    });
  } catch (err) { console.error("removePointageSource:", err); }
}

async function syncPassageToPointage(intv, passage) {
  if (!intv || !passage || !passage.date || !passage.tech) return false;
  const detail = intv.sousType === "Installation" ? `Installation · ${intv.machine}` : intv.machine;
  const hoursVal = enHeures(passage.qte, passage.unite);
  const sourceId = "dossier_" + intv.id + "_" + idJourTech(passage.date, passage.tech);
  return syncPointageEntry({ date: passage.date, tech: passage.tech, client: intv.client, detail, affaire: intv.affaire || "", heures: hoursVal, sourceId, preserveExistingHours: false, statut: "confirme", interventionId: intv.id });
}

async function syncInterventionToPointage(intv, opts = {}) {
  if (!intv || !intv.date || !intv.client || intv.multiJours) return 0;
  // Les fiches V67 archivées ont déjà été pointées dans la transaction d’archivage.
  if (intv.fichePointage) return 0;
  const techs = parseTechList(intv.technicien);
  if (techs.length === 0) return 0;
  let count = 0;

  if (intv.type === "Préventif") {
    // Règle stricte : pas de préventif dans la présence tant qu'il n'est pas clôturé (Terminé ou Archivé)
    if (intv.statut !== "Terminé" && intv.statut !== "Archivé") return 0;
    const pool = [...allInterventions, ...archivedInterventions];
    const sameDay = pool.filter((x) => x.type === "Préventif" && x.client === intv.client && x.date === intv.date && (x.statut === "Terminé" || x.statut === "Archivé" || x.id === intv.id));
    const uniqueCount = Math.max(1, new Set(sameDay.map((x) => x.id)).size);
    const detail = uniqueCount > 1 ? `Préventif (${uniqueCount} mach.)` : intv.machine;
    const affaire = intv.affaire || (sameDay.find((x) => x.affaire) || {}).affaire || "";
    const sourceId = "prev_" + recurrenceId(intv.client, intv.date);
    for (const tech of techs) {
      if (await syncPointageEntry({ date: intv.date, tech, client: intv.client, detail, affaire, heures: opts.heures ?? HEURES_JOUR, sourceId, preserveExistingHours: opts.preserveExistingHours !== false, statut: opts.statut || "estime", interventionId: intv.id })) count++;
    }
    return count;
  }

  if (intv.type === "Curatif") {
    const detail = intv.sousType === "Installation" ? `Installation · ${intv.machine}` : intv.machine;
    const sourceId = intv.sourcePointage || "cur_" + intv.id;
    const h = opts.heures ?? intv.heures ?? HEURES_JOUR;
    for (const tech of techs) {
      if (await syncPointageEntry({ date: intv.date, tech, client: intv.client, detail, affaire: intv.affaire || "", heures: h, sourceId, preserveExistingHours: opts.preserveExistingHours === true, statut: opts.statut || "estime", interventionId: intv.id })) count++;
    }
  }
  return count;
}

function openAffaireModal({ title, subtitle, currentValue, dateStr, onSave }) {
  const old = $("affaireModal"); if (old) old.remove();
  const ov = document.createElement("div");
  ov.id = "affaireModal";
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[90] px-3 backdrop-blur-sm";
  ov.innerHTML = `<form class="bg-white rounded-2xl shadow-2xl max-w-sm w-full p-5 space-y-4">
    <div class="flex justify-between items-start border-b pb-3">
      <div><h3 class="text-base font-bold text-slate-800"><i class="fa-solid fa-briefcase text-purple-600 mr-2"></i>${esc(title)}</h3><p class="text-xs text-slate-500 mt-0.5">${esc(subtitle)}</p></div>
      <button type="button" data-close class="text-slate-400 hover:bg-slate-100 w-8 h-8 rounded-full"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div>
      <label class="block text-xs font-bold text-slate-600 mb-1">N° d'Affaire (Sage prioritaire, ou auto)</label>
      <div class="flex gap-2">
        <input type="text" name="affaire" value="${esc(currentValue || "")}" placeholder="Ex : AFF-2611-001" class="flex-1 px-3 py-2 border border-slate-300 rounded-xl text-sm font-bold">
        <button type="button" id="btnGenAutoAff" class="px-3 py-2 bg-purple-100 hover:bg-purple-200 text-purple-800 rounded-xl text-xs font-bold whitespace-nowrap">Auto</button>
      </div>
    </div>
    <div class="flex gap-2">
      <button type="button" data-close class="flex-1 py-2.5 bg-slate-100 rounded-xl text-sm font-bold">Annuler</button>
      <button type="submit" class="flex-1 py-2.5 bg-brand-600 text-white rounded-xl text-sm font-bold">Enregistrer</button>
    </div>
  </form>`;
  document.body.appendChild(ov);
  const form = ov.querySelector("form"), inp = form.elements.affaire;
  ov.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => ov.remove()));
  ov.querySelector("#btnGenAutoAff").addEventListener("click", async () => {
    const b = ov.querySelector("#btnGenAutoAff"); b.disabled = true; b.textContent = "...";
    try { inp.value = await allocateAutoAffaire(dateStr); }
    catch (err) { toast("Réservation impossible : " + (err.code || err.message), "error"); }
    b.disabled = false; b.textContent = "Auto";
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]'); btn.disabled = true;
    await onSave(String(inp.value || "").trim());
    ov.remove();
  });
}

function editDossierAffaire(id) {
  if(!isAdmin)return;
  const intv = allInterventions.find((x) => x.id === id); if (!intv) return;
  openAffaireModal({
    title: "N° d'Affaire du dossier",
    subtitle: `${intv.client} · ${intv.machine}`,
    currentValue: intv.affaire || "",
    dateStr: intv.date,
    onSave: async (affaire) => {
      await safe(async () => {
        await updateDoc(doc(db, "interventions", id), { affaire });
        const badge = $("dossierAffaireBadge");
        if (badge) {
          if (affaire) { badge.textContent = "Aff. " + affaire; badge.classList.remove("hidden"); }
          else { badge.textContent = ""; badge.classList.add("hidden"); }
        }
        const updated = { ...intv, affaire };
        for (const p of dossierData.passages || []) await syncPassageToPointage(updated, p);
      }, "N° d'affaire mis à jour.");
    }
  });
}

async function syncMonthPointage() {
  const ym = ptMonth;
  if (ptClotures[ym] || !navigator.onLine) return toast("Synchronisation impossible hors ligne ou sur un mois clôturé.", "error");
  toast("Synchronisation des interventions du mois…");
  let synced = 0;
  try {
    const pool = [...allInterventions, ...archivedInterventions];
    const aSynchroniser = pool.filter(x => !x.fichePointage && x.date <= localDateStr());
    // 1. Curatifs simples du mois
    for (const intv of aSynchroniser.filter((x) => x.type === "Curatif" && !x.multiJours && String(x.date || "").startsWith(ym))) {
      synced += await syncInterventionToPointage(intv, { preserveExistingHours: true });
    }
    // 2. Dossiers multi-jours (dépannages & installations) : on synchronise leurs passages du mois
    for (const intv of pool.filter((x) => x.multiJours)) {
      const snap = await getDocs(collection(db, "interventions", intv.id, "passages"));
      for (const d of snap.docs) {
        const p = d.data();
        if (String(p.date || "").startsWith(ym)) {
          if (await syncPassageToPointage(intv, p)) synced++;
        }
      }
    }
    // 3. Préventifs UNIQUEMENT s'ils sont clôturés (Terminé ou Archivé) dans le mois

    for (const intv of aSynchroniser.filter((x) => x.type === "Préventif" && (x.statut === "Terminé" || x.statut === "Archivé") && String(x.date || "").startsWith(ym))) {
      synced += await syncInterventionToPointage(intv, { preserveExistingHours: true });
    }
    toast(`Synchronisation : ${synced} écriture(s) confirmée(s). Les fiches déjà pointées sont conservées.`, "info");
  } catch (err) {
    console.error("syncMonthPointage:", err);
    toast("Synchronisation échouée : " + (err.code || err.message), "error");
  }
}


// ---------------------------------------------------------------------
// N° D'AFFAIRE SUR ANCIENNES INTERVENTIONS / INSTALLATIONS / HISTORIQUE
// ---------------------------------------------------------------------
function editAnyAffaire(id) {
  if(!isAdmin)return;
  const intv = allInterventions.find((x) => x.id === id) || archivedInterventions.find((x) => x.id === id);
  if (!intv) return toast("Intervention introuvable.", "error");
  if (intv.fichePointage) {
    const ouvrir = async () => {
      const fiche = await getDocFromServer(doc(db, "historique_interventions", intv.fichePointage));
      if (!fiche.exists()) throw new Error("Fiche liée introuvable.");
      fusionHistorique([fiche]);
      editHistoriqueAffaire(fiche.id);
    };
    return safe(ouvrir);
  }
  openAffaireModal({
    title: "N° d'Affaire",
    subtitle: `${intv.client} · ${intv.machine}`,
    currentValue: intv.affaire || "",
    dateStr: intv.date,
    onSave: async (affaire) => {
      await safe(async () => {
        await updateDoc(doc(db, "interventions", id), { affaire });
        const updated = { ...intv, affaire };
        if (updated.multiJours) {
          const snap = await getDocs(collection(db, "interventions", id, "passages"));
          for (const d of snap.docs) await syncPassageToPointage(updated, d.data());
        } else if (updated.type === "Curatif" || updated.statut === "Terminé" || updated.statut === "Archivé") {
          await syncInterventionToPointage(updated, { preserveExistingHours: true });
        }
      }, affaire ? `N° d'affaire ${affaire} enregistré.` : "N° d'affaire retiré.");
    }
  });
}

function editHistoriqueAffaire(id) {
  if(!peutCorrigerSav(historiqueDB.find(x=>x.id===id)))return;
  const h = historiqueDB.find((x) => x.id === id);
  if (!h) return;
  openAffaireModal({
    title: `N° d'Affaire — ${h.numero_fisav}`,
    subtitle: `${h.client} · ${h.machine}`,
    currentValue: h.numero_affaire || "",
    dateStr: h.date_intervention,
    onSave: async (numero_affaire) => {
      await safe(async () => {
        await corrigerFiche(doc(db, "historique_interventions", id), { numero_affaire });
        h.numero_affaire = numero_affaire;
        renderHistorique();
        if(!isAdmin)return;
        const linkedIds = Array.isArray(h.interventions_ids) ? h.interventions_ids : [];
        for (const intvId of linkedIds) {
          const intv = allInterventions.find((x) => x.id === intvId) || archivedInterventions.find((x) => x.id === intvId);
          if (!intv || intv.fichePointage === id) continue;
          await updateDoc(doc(db, "interventions", intvId), { affaire: numero_affaire });
          const updated = { ...intv, affaire: numero_affaire };
          if (updated.multiJours) {
            const snap = await getDocs(collection(db, "interventions", intvId, "passages"));
            for (const d of snap.docs) await syncPassageToPointage(updated, d.data());
          } else {
            await syncInterventionToPointage(updated, { preserveExistingHours: true });
          }
        }
      }, numero_affaire ? `N° d'affaire ${numero_affaire} enregistré.` : "N° d'affaire retiré.");
    }
  });
}

// ---------------------------------------------------------------------
// NOTIFICATION TECHNICIEN (TO-DO LIST : WHATSAPP / EMAIL)
// ---------------------------------------------------------------------
function openTodoNotifyModal(id) {
  const t = todoList.find((x) => x.id === id); if (!t) return;
  const old = $("todoNotifyModal"); if (old) old.remove();
  const techs = (t.techs || []).join(", ") || "Équipe A2CIM";
  const savedKey = "gmao_tech_email_" + (t.techs && t.techs.length === 1 ? t.techs[0] : "team");
  const savedEmail = ls.get(savedKey) || "";

  const lines = [
    `Bonjour ${techs},`,
    ``,
    `Une tâche vous a été assignée sur GMAO A2CIM :`,
    `• Tâche : ${t.titre}`,
    t.priorite === "Urgente" ? `• Priorité : URGENTE` : `• Priorité : Normale`,
    t.echeance ? `• Échéance : ${fmtDate(t.echeance)}` : "",
    t.client ? `• Client / Machine : ${t.client}${t.machine ? " — " + t.machine : ""}` : "",
    t.detail ? `• Détail : ${t.detail}` : "",
    ``,
    `Merci de confirmer la prise en charge sur l'application.`
  ].filter((x, i, a) => x !== "" || (i > 0 && a[i - 1] !== "")).join("\n");

  const waText = [
    `Bonjour *${techs}*,`,
    ``,
    `📋 *Nouvelle tâche A2CIM*`,
    `*Tâche :* ${t.titre}`,
    t.priorite === "Urgente" ? `🚨 *Priorité :* URGENTE` : "",
    t.echeance ? `📅 *Échéance :* ${fmtDate(t.echeance)}` : "",
    t.client ? `🏭 *Client :* ${t.client}${t.machine ? " (" + t.machine + ")" : ""}` : "",
    t.detail ? `📝 *Détail :* ${t.detail}` : ""
  ].filter(Boolean).join("\n");

  const ov = document.createElement("div");
  ov.id = "todoNotifyModal";
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[85] px-3 backdrop-blur-sm";
  ov.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-4">
    <div class="flex justify-between items-start border-b pb-3">
      <div><h3 class="text-lg font-bold text-slate-800"><i class="fa-solid fa-paper-plane text-brand-500 mr-2"></i>Prévenir le technicien</h3><p class="text-xs text-slate-500 mt-0.5">${esc(techs)} · ${esc(t.titre)}</p></div>
      <button type="button" data-close class="text-slate-400 hover:bg-slate-100 w-8 h-8 rounded-full"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div>
      <label class="block text-xs font-bold text-slate-600 mb-1">Email du destinataire <span class="font-normal text-slate-400">(mémorisé pour la prochaine fois)</span></label>
      <input type="email" id="notifyTechEmail" value="${esc(savedEmail)}" placeholder="ex: technicien@a2cim.net" class="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm">
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <button type="button" id="btnNotifyWA" class="py-3 bg-green-500 hover:bg-green-600 text-white font-bold rounded-xl text-sm shadow-sm"><i class="fa-brands fa-whatsapp text-base mr-2"></i>WhatsApp</button>
      <button type="button" id="btnNotifyMail" class="py-3 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-xl text-sm shadow-sm"><i class="fa-solid fa-envelope mr-2"></i>Email</button>
    </div>
  </div>`;
  document.body.appendChild(ov);
  ov.querySelector("[data-close]").addEventListener("click", () => ov.remove());
  ov.querySelector("#btnNotifyWA").addEventListener("click", () => {
    window.open(`https://wa.me/?text=${encodeURIComponent(waText)}`, "_blank", "noopener");
    ov.remove();
  });
  ov.querySelector("#btnNotifyMail").addEventListener("click", () => {
    const email = ($("notifyTechEmail").value || "").trim();
    if (email) ls.set(savedKey, email);
    const subj = `[GMAO A2CIM] Tâche : ${t.titre}`;
    window.location.href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(lines)}`;
    ov.remove();
  });
}

// ---------------------------------------------------------------------
// Capture de ce que l’administrateur a effectivement vérifié à l’écran.
function etatMois(ym, days) {
  return {
    mois: ym, adresse: appSettings.compta_email || "compta@a2cim.net",
    etudes: appSettings.etudes_samedi || [],
    jours: days.flatMap(d => TECHS.map(t => ptDocs[d + "__" + t]?.entrees ?? null)),
    feries: days.map(d => ptFeries[d]?.libelle ?? null)
  };
}

async function cloturerMois(etat, totaux, sommes) {
  const ym = etat.mois, days = monthDays(ym);
  const ref = doc(db, "clotures_pointage", ym);
  const journal = doc(collection(db, "journal_clotures"));
  const jours = days.flatMap(d => TECHS.map(t => doc(db, "pointage", idJourTech(d, t))));
  const feries = days.map(d => doc(db, "feries", d));
  const modifie = () => new Error("Le relevé a changé. Rouvrez-le et vérifiez les données.");
  if (ptMonth !== ym || cleStable(etatMois(ym, days)) !== cleStable(etat)) throw modifie();
  if (ptDocList.some(x => !TECHS.includes(x.tech) || x.id !== idJourTech(x.date,x.tech)))
    throw new Error("Identifiant de pointage non reconnu. Vérifiez les journées avant de clôturer.");
  etat.jours.filter(Boolean).forEach(verifierJour);
  await runTransaction(db, async tx => {
    if ((await tx.get(ref)).exists()) throw new Error("Ce mois a déjà été clôturé.");
    const params = (await tx.get(doc(db, "settings", "general"))).data() || {};
    // Lire aussi les journées encore vides afin de détecter une saisie concurrente.
    const lire = async refs => {
      const docs = [];
      for (let i = 0; i < refs.length; i += 20)
        docs.push(...await Promise.all(refs.slice(i, i + 20).map(r => tx.get(r))));
      return docs;
    };
    const actuel = {
      mois: ym, adresse: params.compta_email || "compta@a2cim.net",
      etudes: params.etudes_samedi || [],
      jours: (await lire(jours)).map(d => d.data()?.entrees ?? null),
      feries: (await lire(feries)).map(d => d.data()?.libelle ?? null)
    };
    if (cleStable(actuel) !== cleStable(etat)) throw modifie();
    const validation = {
      ym, valide_par: currentUser.email, valide_le: serverTimestamp(), destinataire: etat.adresse,
      totaux, sommes, etudes_samedi: etat.etudes
    };
    tx.set(ref, validation);
    tx.set(journal, { ym, action: "cloture", auteur: currentUser.uid, date: serverTimestamp(), totaux });
  });
}

function openComptaEmailModal() {
  if (!isAdmin) return;
  if (!navigator.onLine) return toast("Connexion requise pour vérifier la clôture.", "error");
  const ym = ptMonth;
  const etat = etatMois(ym, monthDays(ym));
  const dejaClos = ptClotures[ym];
  const old = $("comptaEmailModal"); if (old) old.remove();
  const days = monthDays(ptMonth), today = localDateStr();
  const [y, m] = ptMonth.split("-").map(Number);
  const monthLabel = new Date(y, m - 1, 1).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  const sums = TECHS.map((t) => ({ tech: t, ...techSummary(t, days, ptDocs, ptFeries, today) }));
  const T = sums.reduce((a, s) => ({ worked: a.worked + s.worked, abs: a.abs + s.abs, joursTrav: a.joursTrav + s.joursTrav, joursNormaux: a.joursNormaux + s.joursNormaux, deplacements: a.deplacements + s.deplacements, missing: a.missing + s.missing }), { worked: 0, abs: 0, joursTrav: 0, joursNormaux: 0, deplacements: 0, missing: 0 });
  const absDays = (h) => fmtH(q4(h / HEURES_JOUR));
  const missingList = sums.filter((s) => s.missing > 0);

  const warnHTML = missingList.length
    ? `<div class="bg-amber-50 border border-amber-200 text-amber-900 p-3 rounded-xl text-xs"><p class="font-bold mb-1"><i class="fa-solid fa-triangle-exclamation mr-1"></i>Jours ouvrés non saisis :</p><p>${missingList.map((s) => `${esc(s.tech)} (${s.missing} j)`).join(" · ")}</p></div>`
    : `<div class="bg-green-50 border border-green-200 text-green-800 p-3 rounded-xl text-xs font-bold"><i class="fa-solid fa-circle-check mr-1"></i>Tous les jours ouvrés écoulés sont complétés.</div>`;

  const comptaEmail = dejaClos?.destinataire || etat.adresse;
  const estCount = ptDocList.reduce((n, d) => n + (d.entrees || []).filter((e) => e.statut === "estime").length, 0);
  const estWarn = estCount ? `<div class="bg-amber-50 border border-amber-200 text-amber-900 p-3 rounded-xl text-xs"><i class="fa-solid fa-clock mr-1"></i><b>${estCount} ligne(s) encore en statut « Estimé »</b> (ouvrez les cases pour confirmer si besoin).</div>` : "";
  const ov = document.createElement("div");
  ov.id = "comptaEmailModal";
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[85] px-3 backdrop-blur-sm";
  ov.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl max-w-lg w-full p-5 space-y-4">
    <div class="flex justify-between items-start border-b pb-3">
      <div><h3 class="text-lg font-bold text-slate-800"><i class="fa-solid fa-envelope-circle-check text-brand-600 mr-2"></i>Clôture et brouillon comptable</h3><p class="text-xs text-slate-500 mt-0.5 capitalize">Période : <b>${esc(monthLabel)}</b> · Destinataire : <b>${esc(comptaEmail)}</b></p></div>
      <button type="button" data-close class="text-slate-400 hover:bg-slate-100 w-8 h-8 rounded-full"><i class="fa-solid fa-xmark"></i></button>
    </div>
    ${warnHTML}${estWarn}
    <div class="grid grid-cols-3 gap-2 text-center bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs">
      <div><p class="text-slate-500">Jours trav.</p><p class="text-base font-bold text-slate-800">${fmtH(T.joursTrav)} j</p></div>
      <div><p class="text-slate-500">Déplacements</p><p class="text-base font-bold text-brand-700">${T.deplacements}</p></div>
      <div><p class="text-slate-500">Total heures</p><p class="text-base font-bold text-slate-800">${fmtH(T.worked)} h</p></div>
    </div>
    <label class="flex items-start gap-2.5 text-sm text-slate-700 bg-blue-50/60 border border-blue-200 p-3 rounded-xl cursor-pointer select-none">
      <input type="checkbox" id="chkComptaVerified" class="w-4 h-4 mt-0.5 rounded border-slate-300 text-brand-600">
      <span>Je confirme que le relevé de <b>${esc(monthLabel)}</b> est vérifié. ${dejaClos ? "Le mois est déjà clôturé." : "La validation verrouillera le mois."}</span>
    </label>
    <p class="text-[11px] text-slate-500"><i class="fa-solid fa-paperclip mr-1"></i>Pensez à joindre le fichier <b>Presence_${esc(ptMonth)}.pdf</b> dans l'email qui va s'ouvrir.</p>
    <div class="flex flex-col sm:flex-row gap-2 pt-1">
      <button type="button" id="btnComptaPdfFirst" class="px-4 py-2.5 bg-red-100 hover:bg-red-200 text-red-800 font-bold rounded-xl text-xs"><i class="fa-solid fa-file-pdf mr-1"></i>Générer le PDF</button>
      <button type="button" id="btnComptaSend" disabled class="flex-1 py-2.5 bg-brand-600 hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold rounded-xl text-sm shadow-sm"><i class="fa-solid fa-paper-plane mr-2"></i>${dejaClos ? "Préparer le brouillon" : "Clôturer et préparer le mail"}</button>
    </div>
  </div>`;
  document.body.appendChild(ov);
  const chk = ov.querySelector("#chkComptaVerified"), sendBtn = ov.querySelector("#btnComptaSend");
  chk.addEventListener("change", () => { sendBtn.disabled = !chk.checked; });
  ov.querySelector("[data-close]").addEventListener("click", () => ov.remove());
  ov.querySelector("#btnComptaPdfFirst").addEventListener("click", () => { ov.remove(); exportPointagePdf(); });
  sendBtn.addEventListener("click", async () => {
    if (!chk.checked || sendBtn.disabled) return;
    sendBtn.disabled = chk.disabled = true;
    try {
      if (dejaClos) {
        const verification = await getDocFromServer(doc(db, "clotures_pointage", ym));
        if (!verification.exists() || cleStable(verification.data()) !== cleStable(dejaClos))
          throw new Error("Clôture modifiée. Rouvrez le relevé.");
      } else {
        await confirmer(cloturerMois(etat, T, sums));
      }
    } catch (err) {
      console.error("cloture:", err);
      chk.disabled = sendBtn.disabled = false;
      return toast("Clôture non confirmée. Aucun mail préparé. " + (err.code || err.message), "error");
    }
    const subj = `A2CIM - Relevé de présence et déplacements - ${monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1)}`;
    const recapLines = (dejaClos?.sommes || sums).map((s) => `- ${s.tech} : ${fmtH(s.joursTrav)} j travaillés (${fmtH(s.joursNormaux)} j normaux, ${s.deplacements} déplacement(s)), ${fmtH(s.worked)} h, absences : ${absDays(s.abs)} j`).join("\n");
    const bilan = dejaClos?.totaux || T;
    const body = [
      `Bonjour,`,
      ``,
      `Veuillez trouver ci-joint le relevé mensuel vérifié et clôturé de présence et déplacements de l'équipe technique A2CIM pour la période : ${monthLabel}.`,
      ``,
      `RÉCAPITULATIF PAR TECHNICIEN :`,
      recapLines,
      ``,
      `TOTAL ÉQUIPE : ${fmtH(bilan.joursTrav)} j travaillés | ${bilan.deplacements} déplacement(s) | ${fmtH(bilan.worked)} h | Absences : ${absDays(bilan.abs)} j`,
      ``,
      ``,
      `Cordialement,`,
      `Service SAV A2CIM`
    ].join("\n");
    window.location.href = `mailto:${encodeURIComponent(comptaEmail)}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(body)}`;
    ov.remove();
    toast(`Mois ${monthLabel} clôturé. Joignez le PDF et envoyez le brouillon depuis votre messagerie.`, "success");
  });
}


// ---------------------------------------------------------------------
// Modèle client d'origine, unique pour le papier et le téléchargement.
// L'affaire et les informations de gestion ne figurent jamais sur l'imprimé.
function remplirFicheSAV(h) {
  const fmt = (s) => { const d = parseLocal(s); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)}`; };
  const fmtFull = (s) => { const d = parseLocal(s); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`; };
  const [dT, hT] = String(h.date_tirage || "").split(" ");
  const diag = h.forfait_diag || h.diagnostic || "";
  const preventif = /pr[ée]ventive/i.test(diag);
  const refForfait = h.forfait_ref || (preventif ? "PREV" : "DEPAN");
  const nomForfait = h.forfait_nom || (preventif ? "SAV-Préventif" : "SAV-Depannage");
  const dateValidite = h.date_validite || dT || h.date_intervention || localDateStr();

  $("p_fisav").innerText = h.numero_fisav || "";
  $("p_bottom_fisav").innerText = h.numero_fisav || "";
  $("p_ref").innerText = h.reference_intervention || "";
  $("p_date").innerText = h.date_intervention ? fmt(h.date_intervention) : "";
  $("p_date_tirage").innerText = dT ? fmt(dT) : "";
  $("p_heure_tirage").innerText = hT ? "à "+hT : "";
  $("p_client").innerText = h.client || "";
  $("p_machine").innerText = h.machine || "";
  $("p_ref_machine").innerText = h.machine || "";
  // Le N° d'affaire reste interne (non imprimé sur la fiche client Sage)
  if ($("p_sig_of")) $("p_sig_of").innerText = h.numero_fisav || "";
  if ($("p_sig_validite")) $("p_sig_validite").innerText = fmtFull(dateValidite);
  const travaux = h.travaux_realises || "";
  $("p_travaux_content").innerHTML = esc(travaux).replace(/\n/g, "<br>");

  let rows = `<tr><td>FHSAV-${esc(refForfait)}</td><td>Forfait Horaire ${esc(nomForfait)}${diag ? `<br><span style="padding-left:12px;">${esc(diag)}</span>` : ""}</td><td></td><td style="text-align:right;">0,00</td><td style="text-align:right;">0,00</td></tr>`;
  const techs = h.techniciens_intervenants || [];
  techs.forEach((t) => {
    rows += `<tr><td style="padding-top:3px;">FHTEC-EM2</td><td style="padding-top:3px;">Heure Technicien ${esc(t.nom)}</td><td style="padding-top:3px;text-align:center;">${esc(t.quantite)} ${t.unite === "Heure(s)" ? "H" : "J"}</td><td style="padding-top:3px;text-align:right;">0,00</td><td style="padding-top:3px;text-align:right;">0,00</td></tr>`;
  });
  if (h.nb_deplacements > 0) rows += `<tr><td style="padding-top:3px;"></td><td style="padding-top:3px;">Nombre de déplacements</td><td style="padding-top:3px;text-align:center;">${esc(h.nb_deplacements)}</td><td></td><td></td></tr>`;
  if (h.kilometrage > 0) rows += `<tr><td style="padding-top:3px;"></td><td style="padding-top:3px;">Kilométrage</td><td style="padding-top:3px;text-align:center;">${esc(h.kilometrage)} km</td><td></td><td></td></tr>`;
  rows += '<tr><td style="height:8px;"></td><td></td><td></td><td></td><td></td></tr>';
  $("p_lignes_prestations").innerHTML = rows;
  const allTechs = techs.map((t) => t.nom).join(", ");
  $("p_nom_tech").innerText = allTechs;
  $("p_realise_par").innerText = allTechs;
  $("p_somme_reporter").innerText = h.total_temps || "0,00";

  $("p_page").innerText = "Page : 1";
}

async function telechargerFicheSAV(h) {
  if(!h)throw Error("Fiche introuvable.");
  const media=await pro68.readImages(h);
  remplirFicheSAV(h);
  const tirage=await Atelier.papier(media?.signature);
  await Atelier.pdf(h,tirage);
}

async function printArchivedFiche(id) {
  const h=historiqueDB.find(x=>x.id===id);
  if(!h)return;
  try{
    const media=await pro68.readImages(h);
    remplirFicheSAV(h);
    const tirage=await Atelier.papier(media?.signature);
    tirage.classList.add("imprimerSav");
    const originalTitle=document.title;
    document.title="Fiche_"+String(h.numero_fisav||"SAV").replace(/[^a-zA-Z0-9]/g,"_");
    window.addEventListener("afterprint",()=>{tirage.remove();document.title=originalTitle},{once:true});
    window.print();
  }catch(e){alert(e.message)}
}

async function unlockPointageMonth() {
  if (!isAdmin) return;
  if (!confirm(`Déverrouiller le mois ${ptMonth} pour autoriser de nouvelles modifications ?`)) return;
  const ym = ptMonth, ref = doc(db, "clotures_pointage", ym);
  const journal = doc(collection(db, "journal_clotures"));
  await safe(() => runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists() || cleStable(snap.data()) !== cleStable(ptClotures[ym]))
      throw new Error("État de clôture modifié. Rechargez le relevé.");
    tx.set(journal, { ym, action: "reouverture", auteur: currentUser.uid, date: serverTimestamp(), precedente: snap.data() });
    tx.delete(ref);
  }), `Mois ${ym} déverrouillé.`);
}

async function exportFullBackupJson() {
  if (!isAdmin) return;
  toast("Préparation de la sauvegarde JSON…");
  const btn = $("btnExportJsonBackup");
  if (btn) btn.disabled = true;
  const dump = { format: "gmao-a2cim/68", exported_at: new Date().toISOString(), exported_by: currentUser.email,
    profilsInclus: false, collections: {}, comptes: {} };
  try {
    if (!navigator.onLine) throw new Error("Connexion requise pour la sauvegarde.");
    await confirmer(waitForPendingWrites(db));
    for (const name of COLLECTIONS) {
      const ref = name === "passages" ? collectionGroup(db, name) : collection(db, name);
      const docs = [];
      for await (const page of pagesServeur(ref, 250))
        docs.push(...page.map(d => ({ path: d.ref.path, data: encoder(d.data(), Timestamp) })));
      dump.collections[name] = docs;
      dump.comptes[name] = docs.length;
    }
    verifierExport(dump);
    const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `GMAO_A2CIM_backup_${localDateStr()}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast("Sauvegarde JSON téléchargée.", "success");
  } catch (err) { console.error("backup:", err); toast("Sauvegarde échouée : " + (err.code || err.message), "error"); }
  finally { if (btn) btn.disabled = false; }
}

function openAdminSettingsModal() {
  if (!isAdmin) return;
  const old = $("adminSettingsModal"); if (old) old.remove();
  const ov = document.createElement("div");
  ov.id = "adminSettingsModal";
  ov.className = "fixed inset-0 bg-slate-900 bg-opacity-60 flex items-center justify-center z-[90] px-3 backdrop-blur-sm";
  ov.innerHTML = `<div class="bg-white rounded-2xl shadow-2xl max-w-md w-full p-5 space-y-5">
    <div class="flex justify-between items-start border-b pb-3">
      <div><h3 class="text-lg font-bold text-slate-800"><i class="fa-solid fa-sliders text-brand-600 mr-2"></i>Paramètres &amp; Sauvegarde</h3><p class="text-xs text-slate-500 mt-0.5">Réservé à l'administrateur A2CIM</p></div>
      <button type="button" data-close class="text-slate-400 hover:bg-slate-100 w-8 h-8 rounded-full"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <form id="formAdminSettings" class="space-y-4"><label class="block text-sm font-bold">Ajouter des techniciens<input name="ajout68" class="a-input" placeholder="Noms séparés par une virgule"></label><small>Utilisez les noms des profils Firebase. Aucun compte ne sera créé.</small>
      <div>
        <label class="block text-xs font-bold text-slate-600 mb-1">Email de la comptabilité</label>
        <input type="email" name="compta_email" required value="${esc((appSettings && appSettings.compta_email) || "compta@a2cim.net")}" class="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm">
      </div>
      <div>
        <label class="block text-xs font-bold text-slate-600 mb-1">Études / Formation le samedi (statut « E » automatique)</label>
        <p class="text-[11px] text-slate-500 mb-2">Les techniciens cochés passent en <b>E</b> (0 h, hors absence) chaque samedi, sauf si des heures sont saisies.</p>
        <div class="grid grid-cols-2 gap-2 text-sm bg-slate-50 p-3 rounded-xl border border-slate-200">${TECHS.map((n) => `<label class="flex items-center gap-2 cursor-pointer"><input type="checkbox" name="etudes_samedi" value="${esc(n)}" ${isStudyTech(n) ? "checked" : ""} class="w-4 h-4 rounded border-slate-300 text-teal-600"><span>${esc(n)}</span></label>`).join("")}</div>
      </div>
      <button type="submit" class="w-full py-2.5 bg-brand-600 hover:bg-brand-700 text-white font-bold rounded-xl text-sm">Enregistrer les paramètres</button>
    </form>
    <div class="border-t pt-4 space-y-2">
      <p class="text-xs font-bold text-slate-600">Sauvegarde des données métier</p>
      <p class="text-xs text-slate-500">Exporte les données métier, passages et compteurs au format JSON, hors profils et comptes de connexion.</p>
      <button type="button" id="btnExportJsonBackup" class="w-full py-2.5 bg-slate-900 hover:bg-black text-white font-bold rounded-xl text-sm"><i class="fa-solid fa-file-export mr-2"></i>Exporter sauvegarde JSON</button>
    </div>
  </div>`;
  document.body.appendChild(ov);
  ov.querySelector("[data-close]").addEventListener("click", () => ov.remove());
  ov.querySelector("#btnExportJsonBackup").addEventListener("click", () => exportFullBackupJson());
  ov.querySelector("#formAdminSettings").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email = String(fd.get("compta_email") || "").trim();
    if (!email) return;
    const etudes_samedi = fd.getAll("etudes_samedi");
    const ajout=String(fd.get("ajout68")||"").trim().toUpperCase().split(/[,\n]+/).map(n=>n.trim()).filter(Boolean);
    if(ajout.some(n=>!nomTech68(n)))return alert("Indiquez des noms de 2 à 40 lettres, séparés par une virgule.");
    const extra=ajout.length ? {equipe68:arrayUnion(...ajout)} : {};
    await safe(() => setDoc(doc(db, "settings", "general"), { ...extra, compta_email: email, etudes_samedi, maj: serverTimestamp(), maj_par: currentUser.email }, { merge: true }), "Paramètres enregistrés.");
    ov.remove();
  });
}

// ---------------------------------------------------------------------
// ÉCOUTEURS DÉLÉGUÉS (remplacent tous les onclick/onsubmit inline dynamiques)
// ---------------------------------------------------------------------
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el) return;
  const { act, client, machine, id, key, ref, nom } = el.dataset;
  if(!isAdmin&&['zone-new','del-machine','edit-machine','del-client','del-ht','dossier-delete','dossier-restore','dossier-affaire','edit-affaire','admin-settings'].includes(act))return;
  switch (act) {
    case "kit": return window.ouvrirModalKit(client, machine);
    case "del-machine": return supprimerMachineParc(id, machine);
    case "del-client": return supprimerClientParc(id);
    case "del-ht": return supprimerHypertherm(id);
    case "group": return ouvrirModalGroupe(key);
    case "open-intv": window.fermerModalGroupe(); return ouvrirActionModal(id);
    case "fiche-globale": return redigerFicheGlobaleTerminee(key);
    case "rm-tech": return el.closest(".tech-row").remove();
    case "logout": return pro68 ? pro68.logout() : logout();
    case "open-fiche": return openFiche(id);
    case "print-fiche": return printArchivedFiche(id);
    case "new-fiche": return newFiche();
    case "edit-machine": return openMachineEditor(id, machine);
    case "dossier": return openDossier(id);
    case "dossier-close": return closeDossier();
    case "passage-add": return openPassageForm(id, null);
    case "passage-edit": return openPassageForm(el.dataset.did, id);
    case "passage-del": return supprimerPassage(el.dataset.did, id);
    case "dossier-fiche": return genererFicheDossier(id, el.dataset.mode);
    case "dossier-delete": return supprimerDossier(id);
    case "dossier-restore": return restoreDossier(id);
    case "dossier-affaire": return editDossierAffaire(id);
    case "edit-affaire": return editAnyAffaire(id);
    case "hist-affaire": return editHistoriqueAffaire(id);
    case "doc-folder": docPath = [...docPath, el.dataset.name]; return renderDocs();
    case "doc-nav": docPath = el.dataset.path ? el.dataset.path.split("/") : []; docSearch = ""; if ($("docsSearch")) $("docsSearch").value = ""; return renderDocs();
    case "doc-refresh": docFiles = null; return loadDocs();
    case "zone-pill": zoneFilter[el.dataset.zone] = el.dataset.key; return renderZones();
    case "zone-new": return openAddModalFor(el.dataset.type, el.dataset.sousType);
    case "zone-fiche": return zoneFiche(id);
    case "zone-hist": historiqueFilter = el.dataset.client || ""; if ($("historiqueSearch")) $("historiqueSearch").value = historiqueFilter; renderHistorique(); return showView("historique");
    case "goto": return showView(el.dataset.view);
    case "hist-type": historiqueType = el.dataset.type; return renderHistorique();
    case "todo-new": return openTodoModal(null);
    case "todo-edit": return openTodoModal(id);
    case "todo-notify": return openTodoNotifyModal(id);
    case "todo-toggle": return toggleTodo(id);
    case "todo-del": return deleteTodo(id);
    case "todo-tech": todoTech = el.dataset.tech; ls.set("gmao_todo_tech", todoTech); return renderTodo();
    case "todo-status": todoStatus = el.dataset.status; return renderTodo();
    case "pt-prev": ptMonth = shiftMonth(ptMonth, -1); return subscribePointage();
    case "pt-next": ptMonth = shiftMonth(ptMonth, 1); return subscribePointage();
    case "pt-today": ptMonth = localDateStr().slice(0, 7); return subscribePointage();
    case "pt-tab": ptTab = el.dataset.tab; return renderPointage();
    case "pt-cell": return openDayModal(el.dataset.tech, el.dataset.date);
    case "pt-holiday": return isAdmin ? openHolidayModal(el.dataset.date) : toast("Seul l'administrateur marque les jours fériés.");
    case "pt-holiday-btn": return isAdmin ? openHolidayModal("") : toast("Seul l'administrateur déclare les jours fériés.");
    case "pt-export": return exportPointage();
    case "pt-pdf": return exportPointagePdf();
    case "pt-sync": return syncMonthPointage();
    case "pt-compta": return openComptaEmailModal();
    case "pt-unlock": return unlockPointageMonth();
    case "pt-fill-atelier": return fillTechAtelier(el.dataset.tech);
    case "admin-settings": return openAdminSettingsModal();
    case "del-piece":
      tempKitPieces = tempKitPieces.filter((p) => !(p.ref === ref && p.nom === nom));
      return afficherPiecesKitTemp();
    case "copy-ht": {
      const ht = hyperthermDB.find((h) => h.id === id); if (!ht) return;
      const text = purchaseText(ht, getNextHyperthermCycle(ht.dateInstallation, ht.shifts || 1, ht.modele));
      return navigator.clipboard.writeText(text).then(() => toast("Liste copiée !", "success")).catch(() => toast("Copie impossible.", "error"));
    }
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("[data-machine-form]");
  if (!form) return;
  e.preventDefault();
  const v = (n) => form.querySelector(`[name="${n}"]`).value;
  const ok = await ajouterMachineParc(form.dataset.machineForm, { type: v("type"), repere: v("repere"), serie: v("serie") });
  if (ok) form.reset();
});

// ---------------------------------------------------------------------
// SERVICE WORKER
// ---------------------------------------------------------------------
// (le service worker est enregistré en haut du fichier, avant la connexion)

// V68 · Pilotage et suivi terrain
function nomTech68(n){return typeof n==="string"&&/^[\p{L}][\p{L}\p{M} .’'-]{1,39}$/u.test(n)}
function duree68(x,t=Date.now()){
 return Math.max(0,Number(x.duree68)||0)+(x.debut68?Math.max(0,Math.floor((t-x.debut68)/1000)):0)
}
function classement68(x,jour){
 if(["Terminé","Archivé"].includes(x.statut))return 3;
 if(x.statut==="En cours")return 1;
 return x.statut==="En retard"||(!x.multiJours&&x.date<jour)?2:0;
}
async function deplacer68(x,date,technicien){
 if(!isAdmin||!navigator.onLine)throw Error("Replanification réservée au responsable en ligne.");
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date<localDateStr()||!parseTechList(technicien).length)throw Error("Vérifiez le jour et les techniciens.");
 if(x.date===date&&x.technicien===technicien)return;
 const id=recurrenceId(x.client,x.machine,date,x.type);
 await runTransaction(db,async tx=>{
  const ref=doc(db,'interventions',x.id),snap=await tx.get(ref),old=snap.data();
  if(!old||old.multiJours||!['Planifié','En retard'].includes(old.statut)||old.date!==x.date||affectationEquipe(old.technicien)!==affectationEquipe(x.technicien)||old.client!==x.client||old.machine!==x.machine||old.type!==x.type)throw Error("Intervention modifiée ou déjà commencée. Actualisez le planning.");
  const target=x.date===date?ref:doc(db,'interventions',id);
  if(target!==ref && (await tx.get(target)).exists())throw Error("Une intervention existe déjà pour cette date.");
  for(const month of new Set([old.date.slice(0,7),date.slice(0,7)])){
    const verrou=(await tx.get(doc(db,'clotures_pointage',month))).data();
    if(verrou)throw Error("Mois clôturé.");
  }
  const points=await Promise.all(TECHS.map(t=>tx.get(doc(db,'pointage',idJourTech(old.date,t)))));
  if(old.fichePointage || points.some(p=>(p.data()?.entrees||[]).some(e=>e.interventionId===x.id||e.sourceId==='cur_'+x.id||(old.sourcePointage&&e.sourceId===old.sourcePointage))))throw Error("Cette intervention est déjà pointée. Vérifiez la présence avant de la modifier.");
  const changes={date,technicien,statut:"Planifié",replanifieLe:serverTimestamp()};
  if(old.sourcePointage?.startsWith("cur_parc_"))changes.sourcePointage="cur_parc_"+recurrenceId(x.client,date);
  if(target===ref)tx.update(ref,changes);
  else{tx.set(target,{...old,...changes});tx.delete(ref)}
 });
}
async function minuter68(id,op){
 if(!isStaff || !navigator.onLine)throw Error("Connexion requise pour le chronomètre partagé.");
 const ref=doc(db,"interventions",id);
 await runTransaction(db,async tx=>{
  const x=(await tx.get(ref)).data();
  if(!x||x.multiJours||!['En cours','Planifié','En retard'].includes(x.statut))throw Error("Cette intervention n’est plus disponible.");
  if(op==='pause'&&!x.debut68||op==='start'&&x.debut68)throw Error("Le chronomètre a déjà changé.");
  const fin=op==='stop'?{finSav:acteurSav(),suite_a_planifier:!isAdmin&&!!x.frequence&&x.frequence!=='Ponctuel'}:{};
  tx.update(ref,{...fin,statut:op==='stop'?'Terminé':'En cours',duree68:duree68(x),debut68:op==='start'?Date.now():0});
 });
}
if(window.Atelier)pro68=initialiser68();
function initialiser68(){
 const ui=$("p68"),pref=k=>"a68_"+currentUser.uid+"_"+k,arts=["Planifiées","En cours","En retard","Terminées"];
 const palette=["#235cb2","#7243ac","#ac5512","#16785a","#bb2446","#117089","#5653b3","#4b637a"];
 const call=(a,txt,n="",extra="")=>'<button type="button" class="a-btn '+extra+'" data-p="'+a+'" data-n="'+esc(n)+'">'+txt+'</button>';
 const empty='<p class="a-muted">Aucun résultat pour cette sélection.</p>';
 const dotColor=x=>palette[TECHS.indexOf(parseTechList(x.technicien)[0])%palette.length];
 const dateTxt=d=>d?parseLocal(d).toLocaleDateString("fr-FR",{day:"numeric",month:"short"}):"";
 const day=i=>{const d=new Date();d.setDate(d.getDate()+i);return localDateStr(d)};
 const staffMine=x=>parseTechList(x.technicien).includes(myTech);
 let range=isStaff?'week':'today',mine=userRole==='tech'&&!!myTech,planning="",lastState=null,waiting=false;
 function drawer(title,html){
  ui.innerHTML='<div class="a-drawer"><div class="a-title"><h2>'+esc(title)+'</h2>'+call('close','Fermer')+'</div>'+html+'</div>';
  if(!ui.open)ui.showModal();ui.scrollTop=0;
 }
 ui.onclick=e=>{if(e.target===ui)ui.close()};
 function equipe(names=[]){
  const first=document.querySelector('input[name="tech"]');
  for(const n of Array.isArray(names)?names.map(nomEquipe):[]){
   if(!nomTech68(n)||TECHS.includes(n)||!first)continue;
   TECHS.push(n);
   const row=first.closest("label").cloneNode(true);
   row.querySelector("input").checked=false;row.querySelector("input").value=n;row.querySelector("span").textContent=n;
   first.closest("label").parentElement.append(row);
  }
  if(userRole==="tech"&&profil.nom){
    const match=TECHS.find(t=>t.toLowerCase()===profil.nom.trim().toLowerCase());
    if(match&&match!==myTech){myTech=match;mine=true}
  }
  renderTodo();refresh();updateCalendarEvents();
 }
 function online(){
  $("etatSync").textContent=!navigator.onLine?"Hors ligne":waiting?"En attente":lastState?.fromCache?"Cache local":lastState?"En ligne":"Connexion…";
  $("etatSync").classList.toggle("hors",!navigator.onLine||waiting||!!lastState?.fromCache);
 }
 function view(k){
  document.querySelector('main').scrollTop=0;
  if(k==='dashboard')refresh();
  document.body.dataset.vue=k;
  if(addBtn){if(k==='dashboard')$('dashAdd').append(addBtn);else document.querySelector('.a-head').append(addBtn)}
 
 }
 function listed(list){
  return list.map(x=>call("open",'<div><strong>'+esc(x.client)+'</strong><small>'+esc(x.machine)+' · '+esc(dateTxt(x.date))+'</small></div><span>'+esc(x.sousType||x.type)+'</span>',x.id,"a-row")).join("")||empty;
 }
 const selection=()=>allInterventions.filter(x=>!mine||staffMine(x));
 function dataset(){
  const n=(new Date().getDay()+6)%7;
  const dates=range==='today'?[day(0)]:range==='week'?Array.from({length:7},(_,i)=>day(i-n)):null;
  return [...selection(),...archivedInterventions.filter(x=>!mine||staffMine(x))].filter(x=>dates?dates.includes(x.date):x.date?.slice(0,7)===day(0).slice(0,7))
 }
 const warning=x=>classement68(x,day(0))===2;
 const due=x=>x.type==='Préventif'&&x.date>=day(0)&&x.date<=day(7)&&classement68(x,day(0))===0;
 function notices(){
  const a=selection();return a.filter(x=>warning(x)||due(x)||x.date===day(0)&&classement68(x,day(0))!==3);
 }
 const correctionsSav=()=>isAdmin?historiqueDB.filter(h=>h.modifie_le&&h.modifie_uid!==currentUser.uid).sort((a,b)=>b.modifie_le.seconds-a.modifie_le.seconds).slice(0,30):[];
 const nonLuesSav=()=>correctionsSav().filter(h=>h.modifie_le.seconds*1000+Math.floor((h.modifie_le.nanoseconds||0)/1e6)>Number(ls.get(pref('fichesLues'))||0));
 const suitesSav=()=>isAdmin?[...allInterventions,...archivedInterventions].filter(t=>t.suite_a_planifier===true):[];
 function badgeSav(){
  const nb=notices().length+nonLuesSav().length+suitesSav().length;
  $('alertsN').textContent=nb||'';
  $('svBell').title=nb?nb+' notifications':'Notifications';
 }
 function alertesSav(){
   if(!isAdmin)return '';
   const dossiers=suitesSav(),list=correctionsSav();
   const actions=dossiers.map(x=>call('suiteSav',esc(x.client)+' · '+esc(x.machine)+'<small>Planifier la prochaine visite</small>',x.id,'a-row')).join('');
   const corrections=list.map(h=>call('traceSav','<div><strong>'+esc(h.numero_fisav)+' · '+esc(h.client)+'</strong><small>Modifiée par '+esc(h.modifie_nom||h.modifie_par)+' · '+esc(dateActionSav(h.modifie_le))+'</small></div>',h.id,'a-row')).join('');
   if(list.length)ls.set(pref('fichesLues'),String(list[0].modifie_le.seconds*1000+Math.floor((list[0].modifie_le.nanoseconds||0)/1e6)));
   badgeSav();
   return (actions?'<h3>Visites à planifier</h3>'+actions:'')+(corrections?'<h3>Fiches modifiées</h3>'+corrections:'');
 }
 function prioritesSav(){
   if(isAdmin){
     const n=suitesSav().length,m=nonLuesSav().length;
     const actions=[n?(n+' visite'+(n>1?'s':'')+' à planifier'):'',m?(m+' fiche'+(m>1?'s modifiées':' modifiée')):''].filter(Boolean);
     return actions.length?call('bell',ico('Bell')+esc(actions.join(' · '))+ico('ChevronRight'),'','sv-reminder'):'';
   }
   if(isClient)return '';
   const own=allInterventions.filter(staffMine),urgent=own.filter(warning),todo=own.filter(x=>x.statut==='Terminé');
   const dueNow=own.filter(x=>x.date===day(0)&&classement68(x,day(0))!==3);
   return '<div class="sv-brief">'+[['today','Aujourd’hui',dueNow],['urgent','En retard',urgent],['write','À rédiger',todo]].map(([k,l,a])=>call('prioriteSav','<b>'+a.length+'</b> '+l,k,'sv-priority')).join('')+'</div>';
 }

 const ico=n=>'<svg class="i-sav" aria-hidden="true"><use href="#sav-'+n+'"></use></svg>';
 let tabSAV='all',pageSAV=0,statSAV=-1;
 const initialsSAV=n=>{
  const parts=String(n||'').trim().split(/[\s.]+/).filter(Boolean);
  return (parts[0]?.[0]||'')+(parts.length>1?parts.at(-1)[0]:'');
 };
 const portraitSAV=n=>'<span class="sv-avatar tone'+(Math.max(0,TECHS.indexOf(n))%8)+'" title="'+esc(n)+'" aria-label="'+esc(n)+'">'+esc(initialsSAV(n))+'</span>';
 const orderSAV=(a,b)=>{
   const priority=x=>userRole==='tech'&&x.date===day(0)&&classement68(x,day(0))!==3?-1:x.statut==='En cours'?0:classement68(x,day(0))===2?1:x.statut==='Terminé'?2:x.statut==='Archivé'?4:3;
   return priority(a)-priority(b)||String(a.date||"").localeCompare(String(b.date||""))||String(a.client||"").localeCompare(String(b.client||""),'fr');
 };
 function panelSAV(list,week,counts,max,delta,focus,cur,today){
  const station=$('pilotage'),svg=ico;
  const ranges=[['today','Aujourd’hui'],['week','Semaine'],['month','Mois']];
  const active=list.filter(t=>t.statut!=='Archivé');
  const toWrite=active.filter(t=>t.statut==='Terminé');
  const nav=call('nav','Planning '+svg('ArrowUpRight'),'planning','sv-link');
  const periods=ranges.map(([k,v])=>call('periodSAV',v,k,'sv-period'+(range===k?' chosen':''))).join('');
  const bucket=i=>list.filter(t=>classement68(t,today)===i);
  const stats=arts.map((title,i)=>{
    const jobs=bucket(i),n=jobs.length;
    return call('pickSAV','<span class="sv-k-icon">'+svg(['CalendarDays','Timer','TriangleAlert','CircleCheck'][i])+'</span><span class="sv-k-count"><span>'+title+'</span><strong>'+n+'</strong></span><span class="sv-chevron">'+svg('ChevronRight')+'</span>',i,'sv-stat s'+i+(statSAV===i?' chosen':''));
  }).join('');
  const tabs=[['all','Toutes',list],['urgent','En retard',bucket(2)],['write','À rédiger',toWrite]];
  const data=statSAV>=0?bucket(statSAV):(tabs.find(([k])=>k===tabSAV)||tabs[0])[2];
  const total=data.length,nb=6,last=Math.max(0,Math.ceil(total/nb)-1);
  pageSAV=Math.max(0,Math.min(pageSAV,last));
  const table=data.slice().sort(orderSAV).slice(pageSAV*nb,(pageSAV+1)*nb).map(x=>{
    const techs=parseTechList(x.technicien),cat=classement68(x,today);
    const techContent=techs.length?techs.slice(0,2).map(portraitSAV).join('')+(techs.length>2?'<small>+'+(techs.length-2)+'</small>':techs.length===1?'<span class="sv-techname">'+esc(techs[0])+'</span>':''):'<span>Équipe</span>';
    const tag=x.statut==='Archivé'?'Archivée':['Planifiée','En cours','En retard','Terminée'][cat];
    const label=x.multiJours&&x.sousType==='Installation'?'Installation':x.type;
    const when=x.date===today?'Aujourd’hui':dateTxt(x.date);
    return call('open','<span class="sv-job"><span class="sv-client">'+esc(x.client)+'</span><small>'+esc(x.machine)+'</small></span><span class="sv-type">'+esc(label)+'</span><span class="sv-when">'+esc(when)+'</span>'+(isClient?'':'<span class="sv-tech">'+techContent+'</span>')+'<span class="sv-status s'+cat+'"><i></i>'+tag+'</span>'+svg('ChevronRight'),x.id,'sv-line');
  }).join('');
  const tabsHTML=tabs.filter(([k])=>!isClient||k!=='write').map(([k,n,a])=>call('tabSAV',n+(k!=='all'?' <em>'+a.length+'</em>':''),k,'sv-tab'+(tabSAV===k&&statSAV<0?' chosen':''))).join('');
  const step=(n,icon,caption,disabled)=>'<button type="button" class="sv-step" data-p="pgSAV" data-n="'+n+'" aria-label="'+caption+'" '+(disabled?'disabled':'')+'>'+svg(icon)+'</button>';
  const tableTitle=statSAV<0?'Interventions':arts[statSAV];
  const teamMode=userRole==='tech'&&myTech?'<div class="sv-periods sv-mode">'+call('scopeSav','Mes interventions','mine','sv-period'+(mine?' chosen':''))+call('scopeSav','Toute l’équipe','all','sv-period'+(!mine?' chosen':''))+'</div>':'';
  const head='<div class="sv-controls">'+teamMode+'<div class="sv-periods">'+periods+'</div></div>';
  const tableHTML='<section class="sv-panel sv-table'+(isClient?' sv-clientmode':'')+'"><div class="sv-tabletop"><h3>'+tableTitle+' <small>'+total+'</small></h3>'+nav+'</div><div class="sv-tabs">'+tabsHTML+(statSAV>=0?call('tabSAV','Tout afficher','all','sv-clear'):'')+'</div><div class="sv-line sv-cols"><span>Client / Machine</span><span class="sv-type">Type</span><span class="sv-when">Date</span>'+(isClient?'':'<span class="sv-tech">Technicien</span>')+'<span>Statut</span><span></span></div>'+(table||'<div class="sv-empty">'+svg('CalendarCheck2')+'<b>Aucune intervention</b><span>Modifiez la période ou le filtre.</span></div>')+'<div class="sv-page"><span>'+(total?(pageSAV*nb+1)+' – '+Math.min((pageSAV+1)*nb,total)+' sur '+total:'0 résultat')+'</span><div>'+step(-1,'ChevronLeft','Page précédente',pageSAV===0)+step(1,'ChevronRight','Page suivante',pageSAV===last)+'</div></div></section>';
  const k=focus?classement68(focus,today):null;
  const focusHTML='<section class="sv-focus">'+(focus?
    '<div class="sv-focus-top"><span class="sv-live"><i></i>'+['Prochaine visite','En cours','En retard','Terminée'][k]+'</span>'+(!isClient&&cur?timer(cur):'<strong>'+dateTxt(focus.date)+'</strong>')+'</div><div class="sv-focus-title"><h3>'+esc(focus.client)+'</h3><p>'+esc(focus.machine)+'</p></div>'+call('open','Ouvrir l’intervention '+svg('ArrowRight'),focus.id,'sv-focus-go'):
    '<h3>Planning à jour</h3>'+call('nav','Voir le planning '+svg('ArrowRight'),'planning','sv-focus-go'))+'</section>';
  const graph=week.map((d,i)=>call('date','<b>'+counts[i]+'</b><i style="height:'+Math.max(3,Math.round(78*counts[i]/max))+'px"></i><span>'+['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'][i]+'</span>',d,d===today?'sv-today':'')).join('');
  const chartHTML='<section class="sv-panel sv-activity"><div class="sv-chart-title"><h3>Activité de la semaine</h3><b>'+counts.reduce((n,v)=>n+v,0)+'</b></div><p>'+(delta>0?'+':'')+delta+' par rapport à la semaine passée</p><div class="sv-bars">'+graph+'</div></section>';
  let team='';
  if(isAdmin){
   const jobs=TECHS.map(n=>list.filter(x=>classement68(x,today)!==3&&parseTechList(x.technicien).includes(n)).length);
   const peak=Math.max(1,...jobs);
   const statutDuJour=n=>{
    const affectees=allInterventions.filter(t=>parseTechList(t.technicien).includes(n));
    if(affectees.some(t=>t.statut==='En cours'))return 'En intervention';
    if(affectees.some(t=>t.date===today&&classement68(t,today)!==3))return 'Visite prévue ce jour';
    return 'Aucune visite ce jour';
   };
   team='<section class="sv-panel sv-load"><div class="sv-tabletop"><h3>Charge de l’équipe</h3><span>Interventions ouvertes</span></div><div class="sv-teamgrid">'+TECHS.map((n,i)=>call('work',portraitSAV(n)+'<span class="sv-worker"><span>'+esc(n)+'<b>'+jobs[i]+'</b></span><small>'+statutDuJour(n)+'</small><i><em style="width:'+jobs[i]/peak*100+'%"></em></i></span>',n,'sv-member')).join('')+'</div></section>';
  }
  $('dashActions').innerHTML=head;
  station.innerHTML=prioritesSav()+'<div class="sv-stats">'+stats+'</div><div class="sv-content"><div class="sv-side">'+focusHTML+chartHTML+'</div>'+tableHTML+'</div>'+team;
  station.parentElement.lastElementChild.hidden=true;
  for(const b of document.querySelectorAll('.sv-stat,.sv-tab,.sv-period'))b.setAttribute('aria-pressed',String(b.classList.contains('chosen')));
 }
 function shellSAV(){
  const userTitle=isAdmin?titreInterne:isClient?myClientName:myTech||profil.nom||'Technicien';
  const tablet=matchMedia('(min-width:768px) and (max-width:1060px)');
  const compact=()=>tablet.matches?ls.get('navTablet')!=='0':ls.get('navCompact')==='1';
  const aside=document.querySelector('body>aside');
  const applyCompact=v=>{
    document.body.classList.toggle('savCompact',v);
    document.body.classList.toggle('svExpanded',!v);
    $('svCollapse').setAttribute('aria-label',v?'Développer le menu':'Réduire le menu');
    $('svCollapse').title=v?'Développer le menu':'Réduire le menu';
    $('svCollapse').innerHTML=ico(v?'PanelLeftOpen':'PanelLeftClose');
    if(fullCalendarInstance)setTimeout(()=>fullCalendarInstance?.updateSize(),180);
  };
  $('svCollapse').onclick=()=>{const v=!document.body.classList.contains('savCompact');ls.set(tablet.matches?'navTablet':'navCompact',v?'1':'0');applyCompact(v)};
  applyCompact(compact());tablet.addEventListener('change',()=>applyCompact(compact()));
  $('svAccount').innerHTML=esc(initialsSAV(userTitle).toUpperCase());
  $('svAccount').title=userTitle;
  $('svSubtitle').textContent=userTitle;
  aside.querySelectorAll('.sv-label').forEach(h=>{
   let q=h.nextElementSibling,ok=false;
   while(q&&!q.matches('.sv-label')){if(q.matches('.nav-link:not(.hidden)'))ok=true;q=q.nextElementSibling}
   h.hidden=!ok;
  });
  document.addEventListener('keydown',e=>{
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!ui.open&&!document.querySelector('dialog[open]')){
     e.preventDefault();lookup();
   }
  });
  $('svFind').onclick=()=>setTimeout(()=>$('seek68')?.focus(),30);
  document.body.dataset.vue='dashboard';if(addBtn)$('dashAdd').append(addBtn);
  const fiche=$('view-fiches');
  const editor=fiche.querySelector('#ficheEditBanner + div');
  if(editor){
   editor.classList.add('sv-editor');
   const parts=[...editor.children],left=document.createElement('div'),right=document.createElement('div');
   left.className='sv-writing';right.className='sv-proof';
   const box=(title,nodes,cl='')=>{
    const node=document.createElement('section');node.className='sv-formblock '+cl;
    if(title)node.innerHTML='<h3>'+title+'</h3>';
    for(const i of nodes)if(parts[i])node.append(parts[i]);
    return node;
   };
   left.append(box('Identification',[1,2,3]),box('Intervention',[4,5,6,7]));
   right.append(box('',[0],'sv-ocr'),box('',[8],'sv-attach'),box('',[9],'sv-submit'));
   editor.append(left,right);
  }
 }
 shellSAV();

 let firstSnapshot=true,known=new Set(),lastDate=day(0);
 function refresh(snapshot){
  if(snapshot){
   lastState=snapshot.metadata;waiting=!!lastState?.hasPendingWrites;

   if(location.hash==='#notifications'&&!snapshot.metadata?.fromCache){history.replaceState(null,'',location.pathname);document.querySelector('[data-p="bell"]').click()}
   const assigned=allInterventions.filter(staffMine),now=new Set(assigned.map(x=>x.id));
   if(!firstSnapshot&&assigned.some(x=>!known.has(x.id)))alertDevice('Nouvelle affectation dans le planning.');
   if(!snapshot.metadata?.fromCache){known=now;firstSnapshot=false}
  }
  online();badgeSav();
  const list=dataset(),today=day(0),cur=selection().find(x=>x.statut==="En cours"&&!x.multiJours);
  const week=Array.from({length:7},(_,i)=>day(i-(new Date().getDay()+6)%7));
  const all=[...selection(),...archivedInterventions.filter(x=>!mine||staffMine(x))];
  const counts=week.map(d=>all.filter(x=>x.date===d).length),max=Math.max(...counts,1);
  const prev=week.map(d=>{const t=parseLocal(d);t.setDate(t.getDate()-7);return localDateStr(t)});
  const delta=counts.reduce((s,n)=>s+n,0)-all.filter(x=>prev.includes(x.date)).length;
  const focus=cur||(userRole==='tech'&&selection().find(x=>x.date===today&&classement68(x,today)!==3))||selection().find(warning)||selection().find(x=>x.date>=today&&classement68(x,today)===0);
  $("dashSub").textContent=new Date().toLocaleDateString('fr-FR',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  panelSAV(list,week,counts,max,delta,focus,cur,today);
  $("legende68").innerHTML=isClient?'':'<div class="a-team">'+call('team','Tous')+TECHS.map((n,i)=>call("team",'<i style="background:'+palette[i%8]+'"></i>'+esc(n),n,planning===n?'a-selected':'')).join('')+'</div>';
  tick();
 }
 const timer=x=>'<strong data-time68="'+esc(x.id)+'"></strong>';
 function tick(){
  document.querySelectorAll("[data-time68]").forEach(el=>{
   const t=allInterventions.find(x=>x.id===el.dataset.time68);if(!t)return;
   const s=duree68(t);el.textContent=[Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(p2).join(':');
  });
 }
 function action(x){
  $("a-clock").innerHTML='';
  if(!isStaff||!x||x.multiJours)return;
  $("btnSetEnCours").textContent="Démarrer";
  if(x.statut==='En retard')$("btnSetEnCours").style.display="block";
  if(x.statut==="En cours")$("a-clock").innerHTML='<div class="a-title">'+timer(x)+call(x.debut68?'pause':'start',x.debut68?'Pause':'Reprendre',x.id)+'</div>';
  if(isAdmin&&['Planifié','En retard'].includes(x.statut))$("a-clock").innerHTML=call("move","Déplacer ou réaffecter",x.id);
  if(x.statut==='Terminé')$("a-clock").innerHTML=call('write','Préparer la fiche SAV',x.id);
  tick();
 }
 function readOnly(id){
  const x=allInterventions.find(x=>x.id===id);
  if(x)drawer(x.client,'<h3>'+esc(x.machine)+'</h3><p class="a-muted">'+esc(x.type)+' · '+dateTxt(x.date)+' · '+esc(x.statut)+'</p>'+call("nav","Fiches SAV","historique"));
 }
 function reschedule(x,day=x.date){
  if(!isAdmin||!x)return;
  fermerActionModal();
  drawer("Modifier le planning",'<h3>'+esc(x.client)+' · '+esc(x.machine)+'</h3><label>Nouvelle date<input class="a-input" id="jour68" type="date" value="'+esc(day)+'" min="'+localDateStr()+'"></label><div class="a-list">'+TECHS.map(t=>'<label><input type="checkbox" value="'+esc(t)+'" '+(parseTechList(x.technicien).includes(t)?'checked':'')+'> '+esc(t)+'</label>').join('')+'</div>'+call("saveMove","Enregistrer",x.id,"a-red"));
 }
 function move(info){const date=info.event.startStr.slice(0,10);info.revert();const x=allInterventions.find(x=>x.id===info.event.id);if(x)reschedule(x,date)}
 const timeId=setInterval(()=>{tick();if(lastDate!==day(0)){lastDate=day(0);refresh();if(notices().length)alertDevice('Des échéances sont à vérifier.')}},1000);
 function alertDevice(message){
  if(!isStaff)return;
  toast(message,'info');
  if(!cloud68&&ls.get(pref("alert"))==="oui"&&globalThis.Notification?.permission==="granted"&&navigator.serviceWorker)navigator.serviceWorker.ready.then(sw=>sw.showNotification('A2CIM SAV',{body:message,tag:'a2cim-sav',icon:'icon-192.png'})).catch(()=>{});
 }
 async function token(c,m){
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([c.id,m])));
  return Array.from(new Uint8Array(hash).slice(0,14),b=>b.toString(16).padStart(2,'0')).join('');
 }
 let prevQR='';
 async function scan(){
  if(!location.hash.startsWith('#machine=')||prevQR===location.hash||!clientsCache.length)return;
  const wanted=location.hash.slice(9);
  for(const c of clientsCache)for(const m of c.machines)if(await token(c,m)===wanted){prevQR=location.hash;return machine(c,m)}
  toast("Machine indisponible pour ce profil.","info");
 }
 window.addEventListener('hashchange',()=>{prevQR='';scan()});
 async function machine(c,m){
  if(!c||!c.machines.includes(m))return;
  drawer(m,'<b>'+esc(c.nom)+'</b><div class="a68-qr" id="q68"></div><h3>Interventions</h3>'+listed(allInterventions.filter(x=>x.client===c.nom&&x.machine===m))+'<h3>Fiches SAV</h3><div id="past68">Chargement…</div>');
  const q=$('q68'),out=$("past68");
  await Atelier.ticket(q,await token(c,m));
  if(isStaff)await chargerHistorique();
  const ids=new Set(archivedInterventions.filter(x=>x.client===c.nom&&x.machine===m).map(x=>x.id));
  out.innerHTML=historiqueDB.filter(x=>x.client===c.nom&&(x.machine===m||x.interventions_ids?.some(i=>ids.has(i)))).map(h=>call("pdf",esc(h.numero_fisav)+' · '+dateTxt(h.date_intervention)+' · PDF',h.id,'a-row')).join('')||empty;
 }
 // Un brouillon local par compte. Les médias sont écrits avec la fiche dans le même lot.
 const storage=isStaff?Atelier.vault(pref('fiche')).catch(()=>null):null;
 const fields=()=>Array.from(document.querySelectorAll('#view-fiches [id^="input_"]'));
 const techData=()=>Array.from(document.querySelectorAll('.tech-row')).map(e=>[...e.querySelectorAll('input,select')].map(f=>f.value));
 let images={},busy=()=>false,loaded=true,dirty=false,epoch=0,oldMedia=false;
 const status=text=>$("brouillon").textContent=text;
 async function draft(){
  if(!isStaff||!loaded)return;
  const record={id:currentFicheId,etape:estEtapeSav,fields:Object.fromEntries(fields().map(el=>[el.id,el.value])),techs:techData(),images:structuredClone(images),oldMedia,ids:[...window.__pendingArchive],date:Date.now()};
  try{const v=await storage;if(!v)throw Error();await v.save(record);status("Brouillon enregistré sur cet appareil.")}catch{status("Stockage local indisponible. Conservez la page ouverte.")}
 }
 function attach(){
  const active=epoch;
  busy=Atelier.attachments($("preuves"),images,()=>{if(active===epoch){dirty=true;draft()}});
 }
 async function readImages(h){
  if(!h?.pieces68)return {};
  const snap=await getDoc(doc(db,"pieces_sav",h.id));
  if(!snap.exists())throw Error('Pièces indisponibles. Rechargez la fiche en ligne.');
  return snap.data();
 }
 async function media(h){
  if(!isStaff)return;
  const version=++epoch;
  $("preuves").textContent="Chargement…";loaded=false;dirty=false;oldMedia=!!h?.pieces68;
  try{const data=await readImages(h);if(version!==epoch)return;images=data;loaded=true;attach()}
  catch(e){if(version===epoch)$("preuves").textContent="Chargement des pièces impossible. Rouvrez la fiche en ligne avant validation."}
 }
 async function recover(){
  const v=await storage,d=await v?.get();
  if(!d)return alert("Aucun brouillon disponible sur cet appareil.");
  if(!confirm("Reprendre le brouillon du "+new Date(d.date).toLocaleString('fr-FR')+" et remplacer le formulaire ?"))return;
  if(d.id&&!historiqueDB.some(h=>h.id===d.id))await chargerHistorique();
  if(d.id&&!peutCorrigerSav(historiqueDB.find(h=>h.id===d.id)))throw Error("Fiche d’origine indisponible.");
  fields().forEach(el=>el.value=d.fields[el.id]??'');
  $("fiche-tech-list").innerHTML=d.techs.map(t=>techRowHTML(...t)).join('');
  window.__pendingArchive=d.ids;setEditMode(d.id,!!d.etape);
  reprendreMachineSav(d.id ? historiqueDB.find(h=>h.id===d.id)?.interventions_ids : d.ids);
  epoch++;images=d.images;oldMedia=!!d.oldMedia;dirty=true;loaded=true;attach();status("Brouillon restauré. Vérifiez les heures avant validation.");
 }
 function saved(annexes){
  oldMedia=!!annexes;dirty=false;
  storage?.then(v=>v?.remove()).then(()=>status("Fiche enregistrée.")).catch(()=>status("Fiche enregistrée. Brouillon local à supprimer."));
 }
 if(isStaff){
  media();
  storage.then(v=>v?.get()).then(d=>{if(d)status("Un brouillon est disponible sur cet appareil.")}).catch(()=>{});
  $("view-fiches").addEventListener("input",e=>{
   if(!e.target.matches('input:not([type=file]),textarea,select'))return;
   if(images.signature){delete images.signature;attach();dirty=true;toast("Fiche modifiée. Faites signer à nouveau le client.","info")}
   draft();
  });
  $("view-fiches").addEventListener("click",e=>{
   if(e.target.closest('[data-act="rm-tech"],[onclick*="addFicheTechnician"]'))setTimeout(()=>{if(images.signature){delete images.signature;attach();dirty=true}draft()},0);
  });
 }
 const night=()=>document.body.classList.toggle("nuit68",ls.get(pref("theme"))==="nuit");
 night();
 let cloud68=null;
 if(isStaff)import("./alertes.js").then(m=>{if(m.cleWebPush)cloud68=m.configurer}).catch(()=>{});
 navigator.serviceWorker?.addEventListener('message',e=>{if(e.data?.a2==='notifications')document.querySelector('[data-p="bell"]').click()});
 function profile(){
  const alerts=ls.get(pref("alert"))==="oui";
  drawer("Mon profil",'<h3>'+esc(profil.nom||myClientName||currentUser.email)+'</h3><div class="a-muted">'+esc(currentUser.email)+' · '+(isAdmin?titreInterne:isClient?"Client":"Technicien")+'</div><div class="a-choices">'+call('theme','Mode '+(document.body.classList.contains("nuit68")?'clair':'sombre'))+(isStaff?call('notify',alerts?'Désactiver les alertes de cet appareil':'Activer les alertes de cet appareil')+(cloud68?call('devices','Retirer mes appareils des alertes à distance'):'')+call('erase','Effacer mon brouillon local'):'')+(isAdmin?call('params','Équipe et paramètres'):'')+call("exit","Se déconnecter","","a-red")+'</div>');
 }
 function lookup(){
  drawer("Recherche",'<input id="seek68" class="a-input" type="search" placeholder="Client, machine, technicien…" aria-label="Rechercher"><div id="found68"></div>');
  const input=$('seek68');input.oninput=()=>{const q=input.value.trim().toLowerCase();
   $('found68').innerHTML=listed(selection().filter(x=>[x.machine,x.client,x.technicien,x.affaire].join(" ").toLowerCase().includes(q)).slice(0,60))+
   (q?clientsCache.flatMap(c=>c.machines.filter(m=>(m+" "+c.nom).toLowerCase().includes(q)).map(m=>'<button class="a-btn a-row" data-p="machine" data-c="'+esc(c.id)+'" data-m="'+esc(m)+'">'+esc(c.nom+' · '+m)+'</button>')).slice(0,50).join(''):'')
  };input.focus();input.oninput();
 }
 async function handle(b){
  const {p,n,c,m,f}=b.dataset,x=allInterventions.find(i=>i.id===n);
  switch(p){
   case "close":ui.close();break;
   case "account":profile();break;
   case "params":ui.close();openAdminSettingsModal();break;
   case "theme":ls.set(pref("theme"),document.body.classList.contains("nuit68")?"jour":"nuit");night();profile();break;
   case "erase":if(confirm("Supprimer votre brouillon sur cet appareil ?")){await (await storage)?.remove();status("Brouillon effacé.");ui.close()}break;
   case "exit":return signout68();
   case "find":lookup();break;
   case "devices":
    if(confirm("Retirer tous les appareils de votre compte des alertes distantes ?")){await cloud68("tous");ls.set(pref('alert'),'non');profile()}
    break;
   case "notify":{
    if(ls.get(pref('alert'))==='oui'){await cloud68?.('retirer');ls.set(pref('alert'),'non')}
    else{
     if(!window.Notification||!navigator.serviceWorker)throw Error("Alertes système indisponibles sur cet appareil. La cloche reste active.");
     if(await Notification.requestPermission()!=='granted')throw Error("Autorisation de notification non accordée.");
     await cloud68?.('inscrire');ls.set(pref('alert'),'oui');alertDevice("Alertes activées sur cet appareil.");
    }
    profile();break;
   }
   case "periodSAV":range=n;statSAV=-1;tabSAV='all';pageSAV=0;refresh();break;
   case "tabSAV":statSAV=-1;tabSAV=n;pageSAV=0;refresh();break;
   case "pgSAV":pageSAV+=Number(n);refresh();break;
   case "pickSAV":statSAV=statSAV===Number(n)?-1:Number(n);tabSAV='all';pageSAV=0;refresh();break;
   case "scopeSav":if(userRole==='tech'){mine=n==='mine';pageSAV=0;statSAV=-1;tabSAV='all';refresh()}break;
   case "prioriteSav":{
     const own=allInterventions.filter(staffMine);
     const liste=n==='today'?own.filter(x=>x.date===day(0)&&classement68(x,day(0))!==3):n==='urgent'?own.filter(warning):own.filter(x=>x.statut==='Terminé');
     drawer(n==='today'?'Mes interventions du jour':n==='urgent'?'Mes retards':'Mes fiches à rédiger',listed(liste));break
   }
   case "traceSav":{
     const h=historiqueDB.find(t=>t.id===n);
     if(h&&isStaff)drawer('Suivi de la fiche',suiviSav(h));break
   }
   case "cloreSav":await cloreDepuisHistorique(historiqueDB.find(t=>t.id===n));break;
   case "suiteSav":{
     if(!isAdmin)break;
     const t=suitesSav().find(v=>v.id===n);
     if(!t||!confirm("Planifier la prochaine visite "+t.frequence+" pour "+t.client+" · "+t.machine+" ?"))break;
     await planNextOccurrence(t);
     await updateDoc(doc(db,"interventions",n),{suite_a_planifier:false});
     ui.close();toast("Échéance traitée. Consultez le planning.","success");break
   }
   case "work":drawer(n,listed(dataset().filter(x=>classement68(x,day(0))!==3&&parseTechList(x.technicien).includes(n))));break;
   case "team":planning=n;updateCalendarEvents();refresh();break;
   case "modules":drawer("Tous les modules",'<div class="a-choices">'+[...document.querySelectorAll('aside .nav-link')].filter(link=>!isClient||CLIENT_VIEWS.includes(link.dataset.view)).map(l=>call("nav",esc(l.querySelector('span')?.textContent||l.textContent),l.dataset.view)).join('')+call('account','Mon profil')+'</div>');break;
   case "nav":ui.close();showView(n);break;
   case "stat":drawer(arts[n],listed(dataset().filter(t=>classement68(t,day(0))===Number(n))));break;
   case "date":drawer(dateTxt(n),listed([...selection(),...archivedInterventions.filter(t=>!mine||staffMine(t))].filter(t=>t.date===n)));break;
   case "open":{
    ui.close();
    if(!x){showView("historique");await chargerHistorique();const h=historiqueDB.find(t=>t.interventions_ids?.includes(n));if(h)await telechargerFicheSAV(h);return}
    if(isClient)readOnly(n);else if(x.multiJours)openDossier(n);else ouvrirActionModal(n);break;
   }
   case "write":fermerActionModal();zoneFiche(n);break;
   case "start":case "pause":await minuter68(n,p);fermerActionModal();break;
   case "move":reschedule(x);break;
   case "saveMove":await deplacer68(x,$("jour68").value,[...ui.querySelectorAll('input:checked')].map(n=>n.value).join(", "));ui.close();toast("Planning mis à jour.","success");break;
   case "machine":await machine(clientsCache.find(x=>x.id===c),m);break;
   case "pdf":{const h=historiqueDB.find(t=>t.id===(f||n));if(!h)throw Error('Fiche introuvable.');await telechargerFicheSAV(h);break}
   case "photos":{const h=historiqueDB.find(t=>t.id===f);if(!h)throw Error("Fiche introuvable.");await Atelier.photoPdf(h,await readImages(h));break}
   case "recover":await recover();break;
   case "bell":{
    const a=selection();
    drawer("Notifications",alertesSav()+'<h3>En retard</h3>'+listed(a.filter(warning))+'<h3>À traiter aujourd’hui</h3>'+listed(a.filter(x=>x.date===day(0)&&!due(x)&&!warning(x)&&classement68(x,day(0))!==3))+'<h3>Préventif à 7 jours</h3>'+listed(a.filter(due))+(isStaff?'<h3>Mes affectations à venir</h3>'+listed(a.filter(x=>staffMine(x)&&x.date>day(0)&&classement68(x,day(0))===0)):''));break;
   }
  }
 }
 document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-p]');if(!b||b.disabled)return;
  e.preventDefault();b.disabled=true;
  try{await handle(b)}catch(e){alert(e.message||"Action indisponible.")}finally{b.disabled=false}
 });
 async function signout68(){
  if(waiting&&!navigator.onLine)return alert("Des écritures sont en attente. Reconnectez-vous avant de sortir.");
  if(navigator.onLine)await confirmer(waitForPendingWrites(db));
  if(cloud68 && ls.get(pref('alert'))==='oui' && navigator.onLine){
    try{await cloud68('retirer');ls.set(pref('alert'),'non')}catch{alert('Retrait des notifications impossible. Vérifiez les autorisations du navigateur.')}
  }
  if(ui.open)ui.close();clearInterval(timeId);
  return logout();
 }
 window.addEventListener("online",online);window.addEventListener("offline",online);
 refresh();scan();
 return {view,refresh,equipe,action,scan,move,readOnly,media,readImages,saved,badgeSav,logout:signout68,
   filter:x=>!planning||parseTechList(x.technicien).includes(planning),
   color:x=>!isClient&&dotColor(x)||null,
   start:id=>safe(()=>minuter68(id,'start')),stop:id=>minuter68(id,'stop'),
   pending:()=>!loaded||busy(),capture:()=>oldMedia||dirty||Object.keys(images).length?structuredClone(images):null};
}
