// Clé publique Web Push du projet de recette. Vide = cloche et alertes locales uniquement.
export const cleWebPush="";
const sdk="https://www.gstatic.com/firebasejs/10.8.1/";
export async function configurer(action){
 if(!cleWebPush)return;
 const [{app},{getFunctions,httpsCallable},api]=await Promise.all([import("./firebase-init.js"),import(sdk+"firebase-functions.js"),import(sdk+"firebase-messaging.js")]);
 if(!await api.isSupported())throw Error("Les notifications distantes sont indisponibles sur cet appareil.");
 const messaging=api.getMessaging(app),call=httpsCallable(getFunctions(app),"appareilsSAV");
 if(action==="tous"){await call({action});return}
 const serviceWorkerRegistration=await navigator.serviceWorker.ready;
 const token=await api.getToken(messaging,{vapidKey:cleWebPush,serviceWorkerRegistration});
 if(!token)throw Error("Autorisation des notifications manquante.");
 await call({action,token});
 if(action==="retirer")await api.deleteToken(messaging);
}
