// GMAO A2CIM - Service Worker
// Incrémenter VERSION à chaque déploiement pour renouveler les caches.
const VERSION = 'v68.3.3';
const SHELL_CACHE = `gmao-shell-${VERSION}`;
const CDN_CACHE = `gmao-cdn-${VERSION}`;

const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './metier.js',
  './sauvegarde.js',
  './firebase-init.js',
  './manifest.json',
  './alertes.js','./premium.css','./atelier.css','./atelier.js','./a2cim.jpg','./laser.webp','./Inter-400Regular.woff','./Inter-700Bold.woff','./qr.js','./pdf.js','./allura.woff2',
  './icon-192.png',
  './icon-512.png'
];

// Hôtes de bibliothèques (Tailwind, FontAwesome, FullCalendar, Tesseract, SDK Firebase, polices)
const CDN_HOSTS = [
  'cdn.tailwindcss.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'www.gstatic.com'
];

// Jamais interceptés : Firestore gère lui-même son cache hors-ligne, et l'auth ne doit pas être mise en cache.
const BYPASS_HOSTS = new Set([
  'firestore.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'firebaseappcheck.googleapis.com',
  'www.google.com',
  'www.recaptcha.net'
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      // allSettled : un fichier manquant (ex. icône) ne bloque pas l'installation
      Promise.allSettled(SHELL.map((url) => cache.add(url)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => (k.startsWith('gmao-shell-') || k.startsWith('gmao-cdn-')) && k !== SHELL_CACHE && k !== CDN_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function isCacheable(res) {
  return res && (res.ok || res.type === 'opaque');
}

// Réseau d'abord, cache en secours (fichiers de l'application : toujours à jour si en ligne)
async function networkFirst(request, isNavigation) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const res = await fetch(request);
    if (res && res.status === 200) cache.put(request, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (isNavigation) {
      const shell = await cache.match('./index.html');
      if (shell) return shell;
    }
    return new Response('Hors-ligne', { status: 503, statusText: 'Offline' });
  }
}

// Cache d'abord + mise à jour en arrière-plan (bibliothèques externes)
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CDN_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((res) => { if (isCacheable(res)) cache.put(request, res.clone()); return res; })
    .catch(() => null);
  return cached || (await network) || new Response('', { status: 504 });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (BYPASS_HOSTS.has(url.hostname)) return;

  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req, req.mode === 'navigate' && !/\.pdf$/i.test(url.pathname)));
  } else if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req));
  }
});

// Les messages FCM de ce projet ne contiennent que des données génériques.
self.addEventListener("push",event=>{
 let body;try{body=event.data.json().data}catch{return}
 if(body?.app!=="a2cim-sav")return;
 const texte=body.type==="affectation"?"Une intervention vient de vous être affectée.":"Échéances et retards à consulter dans le planning.";
 event.waitUntil(self.registration.showNotification("A2CIM SAV",{body:texte,tag:"a2cim-"+body.type,icon:"./icon-192.png"}))
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const tabs=await self.clients.matchAll({type:"window"});
  for(const tab of tabs)if(tab.url.startsWith(self.registration.scope)){await tab.focus();tab.postMessage({a2:"notifications"});return}
  await self.clients.openWindow(new URL("./#notifications",self.registration.scope).href);
 })());
});
