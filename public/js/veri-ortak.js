// ============================================================
// ORTAK YARDIMCILAR (Firebase'den bağımsız)
// ============================================================
// İki arka uç da (Firestore ve dosya sunucusu) aynı veri biçimini kullanır.
// Buradaki saf fonksiyonlar her iki modülde de aynen geçerlidir; böylece
// "internet" ve "kurum içi klasör" modları arasında davranış farkı oluşmaz.
//
// ÖNEMLİ: Bu dosya firebasejs'e HİÇBİR şey import etmez. Kurum ağı
// gstatic.com'u engellediğinde bu modül yine de yüklenebilmelidir.
// ============================================================

import { aramaNormal } from './util.js';

export const MALZ_CACHE_PREFIX = 'dmo.malz.v1.';

// Firestore ücretsiz (Spark) kotası — panel bu değerlere göre doluluk gösterir
export const FIRESTORE_FREE_QUOTA = 1024 * 1024 * 1024; // 1 GiB

// Kişi kaydının görünen adı: "Uzm. Dr. Mehmet Ekici"
// Ad alanı ünvanı zaten içeriyorsa (Excel'den gelmiş olabilir) tekrar eklenmez.
export function kisiAd(rec) {
  const unvan = String((rec && rec.unvan) || '').trim();
  const ad = String((rec && rec.ad) || '').trim();
  if (!unvan || !ad) return ad || unvan;
  const nAd = aramaNormal(ad);
  const nUnvan = aramaNormal(unvan);
  if (nUnvan && nAd.startsWith(nUnvan)) return ad;
  return unvan + ' ' + ad;
}

// datetime-local değerini ("YYYY-MM-DDTHH:mm") iki tarih için doğrular.
export function sureDogrula(baslangic, bitis) {
  const b = String(baslangic || '').trim();
  const s = String(bitis || '').trim();
  if (b && s && new Date(s) <= new Date(b)) {
    throw new Error('Bitiş zamanı başlangıçtan sonra olmalı');
  }
  return { baslangic: b, bitis: s };
}

// Timestamp / ISO metni / saniye nesnesi → milisaniye (yoksa null).
export function bitisMs(v) {
  if (!v) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d.getTime();
}

export function sureDoldu(v) {
  const ms = bitisMs(v);
  return ms !== null && Date.now() > ms;
}

// Timestamp/ISO değeri → datetime-local biçimi (yerel saat).
export function dtYerelDeger(v) {
  const ms = bitisMs(v);
  if (ms === null) return '';
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// İhale süresi (ay): 1-24 arası tam sayı; geçersizse 0 (tanımsız).
export function aySureDeger(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.min(24, n);
}

export function malzemeNesnesi(m) {
  const tanim = m.tanim || '';
  const sutKodu = m.sutKodu || '';
  const tasinirKodu = m.tasinirKodu || '';
  const smtKodu = m.smtKodu || '';
  return {
    key: String(m.key === undefined || m.key === null ? '' : m.key),
    sutKodu, tasinirKodu, tanim, smtKodu,
    branslar: Array.isArray(m.branslar) ? m.branslar : [],
    arama: aramaNormal(`${tanim} ${sutKodu} ${tasinirKodu} ${smtKodu}`)
  };
}

export function cacheOku(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

export function cacheYaz(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    // Kota dolduysa eski malzeme önbelleklerini temizleyip bir kez daha dene.
    try {
      Object.keys(localStorage)
        .filter(k => k.indexOf(MALZ_CACHE_PREFIX) === 0)
        .forEach(k => localStorage.removeItem(k));
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e2) { return false; }
  }
}

export function cacheSil(key) {
  try { localStorage.removeItem(key); } catch (e) { /* yoksay */ }
}

/* ---------------- Servis linki → liste (dönem) üyeliği ---------------- */
// Bir servis linki (token) birden çok listeye (döneme) bağlı olabilir:
//   { name, uyeler: { donemId: {serviceId, ad, aySure, branslar} },
//     istekler: { donemId: { materialKey: { miktar, tarih, y, e } } } }
// Eski (tek listeli) belgeler istekler'i doğrudan { materialKey: {...} } tutar;
// aşağıdaki yardımcılar iki biçimi de okur.

export function talepKaydi(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && ('miktar' in v || 'tarih' in v);
}

// Liste (dönem) kimlikleri alan yolu olarak da kullanılır; nokta içermez.
export function donemKey(v) {
  return String(v === undefined || v === null ? '' : v).trim();
}

// Belgenin bağlı olduğu listeler: [{ donemId, serviceId, ad, aySure, branslar }]
export function hubUyeler(pub) {
  const uyeler = pub && pub.uyeler;
  if (uyeler && typeof uyeler === 'object' && !Array.isArray(uyeler)) {
    const list = Object.keys(uyeler).map(id => {
      const u = uyeler[id] || {};
      return {
        donemId: id,
        serviceId: String(u.serviceId || ''),
        ad: String(u.ad || ''),
        aySure: Number(u.aySure) || 0,
        branslar: Array.isArray(u.branslar) ? u.branslar : [],
        malzemeUpdatedAt: String(u.malzemeUpdatedAt || pub.malzemeUpdatedAt || '')
      };
    });
    if (list.length) return list.sort((a, b) => a.ad.localeCompare(b.ad, 'tr'));
  }
  if (!pub || !pub.donemId) return [];
  return [{
    donemId: donemKey(pub.donemId),
    serviceId: String(pub.serviceId || ''),
    ad: String(pub.donemAd || ''),
    aySure: Number(pub.aySure) || 0,
    branslar: Array.isArray(pub.branslar) ? pub.branslar : [],
    malzemeUpdatedAt: String(pub.malzemeUpdatedAt || '')
  }];
}

// Belgenin tüm listelerdeki talepleri { donemId: { materialKey: {...} } }.
export function tumIstekler(pub) {
  const istekler = (pub && pub.istekler) || {};
  const duz = Object.keys(istekler).every(k => talepKaydi(istekler[k]));
  if (!duz) return { ...istekler };
  const out = {};
  const id = donemKey(pub && pub.donemId);
  if (id) out[id] = { ...istekler };
  return out;
}

// Tek bir listenin talepleri { materialKey: { miktar, tarih } }
export function hubIstekler(pub, donemId) {
  const istekler = (pub && pub.istekler) || {};
  const id = donemKey(donemId);
  const dilim = istekler[id];
  if (dilim && typeof dilim === 'object' && !Array.isArray(dilim) && !talepKaydi(dilim)) return dilim;
  const duz = Object.keys(istekler).every(k => talepKaydi(istekler[k]));
  if (!duz || donemKey(pub && pub.donemId) !== id) return {};
  return istekler;
}

export function servisListeleri(data, donemId) {
  const list = Array.isArray(data && data.listeler) ? data.listeler.filter(Boolean).map(String) : [];
  if (!list.length && donemId) list.push(donemKey(donemId));
  return list;
}

// Servis listesini kişi / servis olarak ayırır (panel görünümü için).
export function kisileriAyir(services) {
  const list = Array.isArray(services) ? services : [];
  return {
    servisler: list.filter(s => s.tip !== 'kisi'),
    kisiler: list.filter(s => s.tip === 'kisi')
  };
}

/* ---------------- Şartname yardımcıları ---------------- */

export function normCode(code) {
  return String(code === undefined || code === null ? '' : code)
    .trim()
    .replace(/[\/\\#?%*:|"<>]/g, '-');
}

// Aynı dosya mı? (boyut + ad + değişme zamanı) → gereksiz yüklemeyi atla.
export function ayniDosyaMi(meta, file) {
  if (!meta || !file) return false;
  return Number(meta.size) === Number(file.size)
    && String(meta.fileName || '') === String(file.name || '')
    && Number(meta.lastModified || 0) === Number(file.lastModified || 0);
}

// Dosya boyutundan depolama tahmini. Dosya modunda base64 şişmesi yoktur.
export function tahminiDepolama(dosyalar, katsayi) {
  const ham = (dosyalar || []).reduce((a, s) => a + (Number(s.size) || 0), 0);
  const carpan = Number(katsayi) > 0 ? Number(katsayi) : 1;
  const dolu = Math.round(ham * carpan);
  return {
    ham,
    dolu,
    oran: dolu / FIRESTORE_FREE_QUOTA,
    kalan: Math.max(0, FIRESTORE_FREE_QUOTA - dolu)
  };
}
