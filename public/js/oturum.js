// ============================================================
// YÖNETİCİ OTURUMU — iki modu tek arayüzde birleştirir
// ============================================================
// İnternet modu : Firebase Authentication (e-posta + şifre)
// Kurum içi mod: yerel sunucuda şifre (varsayılan "admin", ilk girişte
//                değiştirilmesi önerilir) + HttpOnly imzalı çerez
//
// Firebase Auth SDK'sı YALNIZCA internet modunda, dinamik olarak yüklenir.
// Böylece kurum ağı gstatic.com'u engellediğinde giriş ekranı yine açılır.
// ============================================================

import { VERI_MODU } from './veri-kaynagi.js';
import { isFirebaseConfigured } from './firebase-config.js';

export const mod = VERI_MODU;
export const dosyaModu = mod === 'dosya';

// Kurum içi modda giriş her zaman mümkündür (yerel şifre). İnternet modunda
// Firebase ayarları boşsa "yapılandırma eksik" ekranı gösterilir.
export const configured = dosyaModu ? true : isFirebaseConfigured();

let _fb = null;          // { signInWithEmailAndPassword, signOut, onAuthStateChanged, auth, configured }

async function firebaseAl() {
  if (_fb) return _fb;
  const [authMod, fb] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js'),
    import('./fb.js')
  ]);
  _fb = {
    signInWithEmailAndPassword: authMod.signInWithEmailAndPassword,
    signOut: authMod.signOut,
    onAuthStateChanged: authMod.onAuthStateChanged,
    sendPasswordResetEmail: authMod.sendPasswordResetEmail,
    auth: fb.auth,
    configured: fb.configured
  };
  return _fb;
}

/* ---------------- yerel sunucu çağrıları ---------------- */

async function yerel(yol, govde) {
  let yanit;
  try {
    yanit = await fetch('/api' + yol, {
      method: govde === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: govde === undefined ? {} : { 'Content-Type': 'application/json' },
      body: govde === undefined ? undefined : JSON.stringify(govde)
    });
  } catch (e) {
    throw new Error('Yerel sunucuya bağlanılamadı. Sunucu bilgisayarda program çalışıyor mu?');
  }
  let veri = null;
  try { veri = await yanit.json(); } catch (e) { veri = null; }
  if (!yanit.ok) throw new Error((veri && veri.hata) || 'İşlem başarısız (' + yanit.status + ')');
  return veri || {};
}

/* ---------------- ortak arayüz ---------------- */

// Kurum içi modda oturum değişimini dinleyenler (giriş/çıkış sonrası
// arayüzün kendini yenilemesi için).
const _dinleyiciler = new Set();

function bildir(kullanici) {
  for (const cb of _dinleyiciler) {
    try { cb(kullanici); } catch (e) { /* yoksay */ }
  }
}

async function yerelDurum() {
  try {
    const v = await yerel('/durum');
    return v && v.girisli ? { email: 'yönetici', ad: 'Yönetici', ilkSifre: !!v.ilkSifre } : null;
  } catch (e) {
    return null;
  }
}

// Oturum durumunu izler. cb(kullanici | null) — kullanici: { email, ad }
export async function oturumIzle(cb) {
  if (dosyaModu) {
    _dinleyiciler.add(cb);
    cb(await yerelDurum());
    return () => _dinleyiciler.delete(cb);
  }
  const fb = await firebaseAl();
  return fb.onAuthStateChanged(fb.auth, user => {
    cb(user ? { email: user.email || '', ad: user.email || '', uid: user.uid } : null);
  });
}

export async function girisYap(email, sifre) {
  if (dosyaModu) {
    const v = await yerel('/giris', { sifre });
    const k = await yerelDurum();
    bildir(k);
    return k || { email: 'yönetici', ad: 'Yönetici', ilkSifre: !!v.ilkSifre };
  }
  const fb = await firebaseAl();
  const kimlik = await fb.signInWithEmailAndPassword(fb.auth, email, sifre);
  return { email: kimlik.user.email || '', ad: kimlik.user.email || '', uid: kimlik.user.uid };
}

export async function cikisYap() {
  if (dosyaModu) { await yerel('/cikis', {}); bildir(null); return; }
  const fb = await firebaseAl();
  await fb.signOut(fb.auth);
}

// Yalnızca internet modunda e-posta ile sıfırlama vardır.
export async function sifreSifirla(email) {
  if (dosyaModu) {
    throw new Error('Kurum içi modda şifre e-posta ile sıfırlanmaz. ' +
      'Sunucu bilgisayarda "npm run sifre" komutuyla yeni şifre belirleyin.');
  }
  const fb = await firebaseAl();
  await fb.sendPasswordResetEmail(fb.auth, email);
}

// Kurum içi modda şifre değiştirme (mevcut şifre doğrulanır).
export async function sifreDegistir(eski, yeni) {
  if (!dosyaModu) throw new Error('Bu ekran yalnızca kurum içi modda kullanılır.');
  await yerel('/sifre', { eski, yeni });
  return { success: true };
}

// Arayüzde gösterilecek kısa mod etiketi.
export function modEtiketi() {
  return dosyaModu ? 'Kurum içi · yerel sunucu' : 'İnternet · Firestore';
}
