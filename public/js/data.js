// ============================================================
// VERİ KATMANI (Firestore)
// ============================================================
// Koleksiyon yapısı:
//   donemler/{donemId}
//     ad, createdAt, file, materialCount, serviceCount, branslar[]
//     donemler/{donemId}/malzemeler/{materialKey}   (herkes okur)
//     donemler/{donemId}/servisler/{serviceId}      (sadece yönetici)
//       id, name, token, listeler[], createdAt
//   publicData/{token}                              (token ile tek doküman okunur)
//     Tek servis linki (token) birden fazla listede (dönemde) geçerli olabilir:
//       name,
//       uyeler:   { donemId: { serviceId, ad, aySure, branslar[] } },
//       istekler: { donemId: { materialKey: { miktar, tarih } } }
//     Eski (tek listeli) belgeler istekler'i doğrudan { materialKey: {...} } tutar;
//     hubUyeler/hubIstekler iki biçimi de okur.
//   sartnameler/{smtKodu}                          (şartname bilgisi — herkes okur)
//     sartnameler/{smtKodu}/parcalar/{i}           (base64 parçaları — herkes okur)
// ============================================================

import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, writeBatch, onSnapshot, deleteField, Timestamp, FieldPath
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';
import { db, auth } from './fb.js';
import { nowIso, randomToken, newId, aramaNormal } from './util.js';

const BATCH_LIMIT = 400;
const LISTE_PARCA_BOYU = 1000;       // tek parça dokümanında saklanan malzeme sayısı
const MALZ_CACHE_PREFIX = 'dmo.malz.v1.';

const donemRef = id => doc(db, 'donemler', String(id).trim());
const malzemelerCol = id => collection(db, 'donemler', String(id).trim(), 'malzemeler');
const listeRef = id => doc(db, 'listeler', String(id).trim());
const listeParcaRef = (id, i) => doc(db, 'listeler', String(id).trim(), 'parcalar', String(i));
const servislerCol = id => collection(db, 'donemler', String(id).trim(), 'servisler');
const publicRef = token => doc(db, 'publicData', String(token || '').trim().toLowerCase());
const sartIndeksRef = () => doc(db, 'sartnameIndeksi', 'ozet');
const stokHafizaRef = () => doc(db, 'stokHafiza', 'ozet');
const genelLinkRef = kod => doc(db, 'genelLinkler', String(kod || '').trim());
const kayitTalepCol = () => collection(db, 'kayitTalepleri');
const kayitTalepRef = id => doc(db, 'kayitTalepleri', String(id || ''));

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

// Link geçerlilik bitişi → Firestore Timestamp (kural karşılaştırması için).
export function bitisTimestamp(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : Timestamp.fromDate(d);
}

// datetime-local değerini ("YYYY-MM-DDTHH:mm") iki tarih için doğrular.
function sureDogrula(baslangic, bitis) {
  const b = String(baslangic || '').trim();
  const s = String(bitis || '').trim();
  if (b && s && new Date(s) <= new Date(b)) {
    throw new Error('Bitiş zamanı başlangıçtan sonra olmalı');
  }
  return { baslangic: b, bitis: s };
}

// Timestamp/ISO değeri → datetime-local biçimi (yerel saat).
export function dtYerelDeger(v) {
  const ms = bitisMs(v);
  if (ms === null) return '';
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// Portal belgesindeki istekBitis alanını ms'ye çevirir (yoksa null).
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

function malzemeNesnesi(m) {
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

function cacheOku(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

function cacheYaz(key, value) {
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

function cacheSil(key) {
  try { localStorage.removeItem(key); } catch (e) { /* yoksay */ }
}

// Firestore hata kodlarını kullanıcıya anlaşılır biçimde döndürür
export function firebaseHata(err) {
  const code = String((err && (err.code || err.name)) || '');
  const msg = String((err && err.message) || err || '');
  if (code.includes('resource-exhausted') || /quota/i.test(msg)) {
    return 'Günlük ücretsiz Firestore kotası doldu. Yarın (Pasifik saati 00:00) sıfırlanır.\n' +
           'Acilse Firebase planını Blaze\'a yükseltin.';
  }
  if (code.includes('permission-denied') || /insufficient permissions/i.test(msg)) {
    return 'Yetki hatası (permission-denied). Projede yayınlanan Firestore kuralları ' +
           'bu koleksiyona izin vermiyor (sartnameler / listeler / sartnameIndeksi / gunluk / ' +
           'stokHafiza / genelLinkler / kayitTalepleri).\n' +
           'Çözüm: Firebase Console → Firestore → Kurallar → firestore.rules içeriğini yapıştır → Yayınla.\n' +
           '(veya terminalde: npm run deploy:rules)';
  }
  if (code.includes('unauthenticated')) {
    return 'Oturum geçersiz. Sayfayı yenileyip tekrar giriş yapın.';
  }
  if (code.includes('unavailable') || code.includes('deadline-exceeded') || /network/i.test(msg)) {
    return 'Ağ bağlantısı kurulamadı. İnterneti kontrol edip tekrar deneyin.';
  }
  if (code.includes('invalid-argument')) {
    return 'Geçersiz veri: dosya adı veya SMT kodu sorunlu olabilir.';
  }
  return (code ? code + ' — ' : '') + (msg || 'Bilinmeyen hata');
}

async function runBatches(tasks) {
  for (let i = 0; i < tasks.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    tasks.slice(i, i + BATCH_LIMIT).forEach(fn => fn(batch));
    await batch.commit();
  }
}

/* ---------------- Yönetici yetki kontrolü ---------------- */

// Firestore kuralları yönetici değilse permission-denied döner.
export async function pingAdmin() {
  await getDocs(query(collection(db, 'donemler'), limit(1)));
  return true;
}

/* ---------------- Dönemler ---------------- */

export async function listDonemler() {
  const snap = await getDocs(collection(db, 'donemler'));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getDonem(id) {
  const snap = await getDoc(donemRef(id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/* ---------------- Değişiklik günlüğü ---------------- */

// Günlük yazımı ana işlemi asla durdurmaz (fire-and-forget).
export function logEkle(tip, islem, hedef, detay) {
  const kayit = {
    zaman: nowIso(),
    kullanici: String((auth && auth.currentUser && auth.currentUser.email) || 'yönetici'),
    tip: String(tip || ''),
    islem: String(islem || ''),
    hedef: String(hedef || ''),
    detay: String(detay || '')
  };
  try {
    setDoc(doc(collection(db, 'gunluk')), kayit).catch(() => {});
  } catch (e) { /* yoksay */ }
  return kayit;
}

export async function listLog(adet = 300) {
  const snap = await getDocs(query(
    collection(db, 'gunluk'),
    orderBy('zaman', 'desc'),
    limit(Math.max(1, Math.min(1000, Number(adet) || 300)))
  ));
  return snap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
}

/* ---------------- Stok / İD hafızası ---------------- */

export async function getStokHafiza() {
  const snap = await getDoc(stokHafizaRef());
  return snap.exists() ? (snap.data() || {}) : null;
}

export async function saveStokHafiza(map) {
  const temiz = {};
  Object.keys(map || {}).forEach(k => {
    const v = map[k];
    if (!k || !v || !v.id) return;
    temiz[k] = { id: String(v.id), kaynak: String(v.kaynak || 'stok') };
  });
  await setDoc(stokHafizaRef(), { map: temiz, updatedAt: nowIso() });
  return { success: true, count: Object.keys(temiz).length };
}

// İhale süresi (ay): 1-24 arası tam sayı; geçersizse 0 (tanımsız).
function aySureDeger(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.min(24, n);
}

export async function createDonem(ad, opts = {}) {
  const name = String(ad || '').trim();
  if (!name) throw new Error('Dönem adı boş olamaz');
  const aySure = aySureDeger(opts.aySure);
  const id = 'donem-' + Date.now();
  const now = nowIso();
  await setDoc(donemRef(id), {
    ad: name,
    aySure,
    createdAt: now,
    updatedAt: now,
    file: '',
    materialCount: 0,
    serviceCount: 0,
    branslar: []
  });
  logEkle('Dönem', 'Oluşturuldu', name, `Dönem kimliği: ${id}`);
  return { id, ad: name, aySure };
}

// Dönem adı ve/veya ihale süresini günceller; servis portallarına da yayar.
export async function updateDonem(donemId, patch = {}) {
  const id = String(donemId).trim();
  const data = { updatedAt: nowIso() };
  if (patch.ad !== undefined) {
    const ad = String(patch.ad).trim();
    if (!ad) throw new Error('Dönem adı boş olamaz');
    data.ad = ad;
  }
  if (patch.aySure !== undefined) data.aySure = aySureDeger(patch.aySure);
  if (Object.keys(data).length === 1) return { success: true };
  await updateDoc(donemRef(id), data);
  await syncPublicData(id);
  logEkle('Dönem', 'Güncellendi', data.ad || id, JSON.stringify(patch));
  return { success: true, ...data };
}

export async function deleteDonem(donemId) {
  const id = String(donemId).trim();
  const [matSnap, svcSnap] = await Promise.all([
    getDocs(malzemelerCol(id)),
    getDocs(servislerCol(id))
  ]);

  // Aynı link birden fazla listede geçerli olabilir; bu yüzden portal belgesi
  // yalnızca son üyelik kalkınca silinir. Aksi halde diğer listelerin talepleri
  // de silinirdi.
  const tokenler = [];
  svcSnap.docs.forEach(s => {
    const t = s.data().token;
    if (t && !tokenler.includes(t)) tokenler.push(t);
  });
  const hubSnaps = await Promise.all(tokenler.map(t => getDoc(publicRef(t))));

  const hubWrites = [];
  const listeGuncellemeleri = [];
  tokenler.forEach((t, i) => {
    const snap = hubSnaps[i];
    if (!snap || !snap.exists()) return;
    const pub = snap.data() || {};
    const istekler = tumIstekler(pub);
    delete istekler[id];
    const uyelerVar = !!(pub.uyeler && typeof pub.uyeler === 'object');
    const uyeler = { ...(uyelerVar ? pub.uyeler : {}) };
    delete uyeler[id];
    const kalan = Object.keys(uyeler);
    if (!kalan.length) {
      hubWrites.push(b => b.delete(publicRef(t)));
      return;
    }
    hubWrites.push(b => b.update(publicRef(t), { uyeler, istekler }));
    // Kalan listelerdeki servis kayıtları, linkin geçerli olduğu listeleri taşır.
    kalan.forEach(k => listeGuncellemeleri.push({ donemId: k, serviceId: uyeler[k].serviceId, listeler: kalan }));
  });

  // Batch içindeki tek bir hata tüm yazmayı düşüreceği için bu güncellemeler ayrı yapılır.
  for (const g of listeGuncellemeleri) {
    try {
      await updateDoc(doc(db, 'donemler', g.donemId, 'servisler', String(g.serviceId)), { listeler: g.listeler });
    } catch (e) { /* yoksay */ }
  }

  // Yeni malzeme özeti/parçaları (kural yoksa yoksay).
  const listeSil = [];
  try {
    const ozet = await getDoc(listeRef(id));
    if (ozet.exists()) {
      const adet = Math.max(0, Math.floor(Number(ozet.data().parcaSayisi) || 0));
      listeSil.push(b => b.delete(listeRef(id)));
      for (let i = 0; i < adet; i++) listeSil.push(b => b.delete(listeParcaRef(id, i)));
    }
  } catch (e) { /* yoksay */ }
  cacheSil(MALZ_CACHE_PREFIX + id);
  try { await runBatches(listeSil); } catch (e) { /* yoksay */ }

  await runBatches([
    ...hubWrites,
    ...svcSnap.docs.map(s => b => b.delete(s.ref)),
    ...matSnap.docs.map(m => b => b.delete(m.ref))
  ]);

  await deleteDoc(donemRef(id));
  logEkle('Dönem', 'Silindi', id, `${matSnap.size} malzeme, ${svcSnap.size} servis`);
  return { success: true };
}

/* ---------------- Malzemeler ---------------- */

// Malzeme listesini tek özet + parça dokümanlara yazar. Parçalar önce,
// özet en son yazılır; böylece yarım liste "hazır" görünmez.
async function listeOzetiYaz(id, kayitlar, branslar) {
  const now = nowIso();
  const parcalar = [];
  for (let i = 0; i < kayitlar.length; i += LISTE_PARCA_BOYU) {
    parcalar.push(kayitlar.slice(i, i + LISTE_PARCA_BOYU));
  }

  let eskiParca = 0;
  try {
    const eskiOzet = await getDoc(listeRef(id));
    if (eskiOzet.exists()) eskiParca = Math.max(0, Math.floor(Number(eskiOzet.data().parcaSayisi) || 0));
  } catch (e) { /* yoksay */ }

  const isler = [];
  parcalar.forEach((parca, i) => isler.push(b => b.set(listeParcaRef(id, i), { materials: parca })));
  for (let i = parcalar.length; i < eskiParca; i++) isler.push(b => b.delete(listeParcaRef(id, i)));
  isler.push(b => b.set(listeRef(id), {
    updatedAt: now,
    count: kayitlar.length,
    parcaSayisi: parcalar.length,
    parcaBoyu: LISTE_PARCA_BOYU,
    branslar: Array.isArray(branslar) ? branslar : []
  }));

  await runBatches(isler);
  return { updatedAt: now, parcaSayisi: parcalar.length };
}

export async function listMaterials(donemId, opts = {}) {
  const id = String(donemId).trim();
  const istenen = String((opts && opts.updatedAt) || '');
  const cacheKey = MALZ_CACHE_PREFIX + id;
  const cached = cacheOku(cacheKey);

  if (cached && Array.isArray(cached.materials)) {
    if (istenen && cached.updatedAt === istenen) return cached.materials;
    // Sürüm bilgisi yoksa (eski publicData) en fazla 10 dakika önbellekten yararlan.
    if (!istenen && cached.updatedAt && (Date.now() - Number(cached.cachedAt || 0)) < 10 * 60 * 1000) {
      return cached.materials;
    }
  }

  // Yeni biçim: malzeme listesi tek özet + birkaç parça dokümanda tutulur.
  // Böylece 700 malzeme = 700 okuma yerine 1-2 okuma olur.
  let ozetVar = false;
  try {
    const ozetSnap = await getDoc(listeRef(id));
    if (ozetSnap.exists()) {
      ozetVar = true;
      const ozet = ozetSnap.data() || {};
      const adet = Math.max(0, Math.floor(Number(ozet.parcaSayisi) || 0));
      const snaps = adet
        ? await Promise.all(Array.from({ length: adet }, (_, i) => getDoc(listeParcaRef(id, i))))
        : [];
      let ham = [];
      snaps.forEach(s => {
        if (s.exists()) ham = ham.concat(Array.isArray(s.data().materials) ? s.data().materials : []);
      });
      const beklenen = Number(ozet.count) || 0;
      if (beklenen && ham.length < beklenen) throw new Error('Liste parçaları eksik');
      const materials = ham.map(malzemeNesnesi);
      // Çağıranın sürümüyle önbelleğe al: aynı sürümle sonraki açılış 0 okuma yapar.
      cacheYaz(cacheKey, { updatedAt: String(istenen || ozet.updatedAt || ''), cachedAt: Date.now(), materials });
      return materials;
    }
  } catch (e) {
    // Özet var ama parçalar okunamadı/eksikse boş liste göstermek yerine hatayı bildir.
    if (ozetVar) throw e;
    // Yeni koleksiyon yok veya kural izin vermiyor: eski alt koleksiyona düş.
  }

  const snap = await getDocs(query(malzemelerCol(id), orderBy('order')));
  const materials = snap.docs.map(d => malzemeNesnesi({ ...(d.data() || {}), key: d.id }));

  // Eski dönem ilk kez açıldığında yeni özete taşı: sonraki açılışlar 1-2 okuma.
  let surum = istenen;
  if (opts.migrate) {
    try {
      const kayitlar = materials.map(m => ({
        key: m.key, sutKodu: m.sutKodu, tasinirKodu: m.tasinirKodu,
        tanim: m.tanim, smtKodu: m.smtKodu, branslar: m.branslar
      }));
      const ozet = await listeOzetiYaz(id, kayitlar, []);
      surum = istenen || ozet.updatedAt;
      // Portallar sürümü görsün diye publicData'ya da yaz (yetki yoksa yoksay).
      try { await syncPublicData(id); } catch (e) { /* yoksay */ }
    } catch (e) { /* kural yoksa yoksay */ }
  }

  cacheYaz(cacheKey, { updatedAt: surum || 'alt', cachedAt: Date.now(), materials });
  return materials;
}

export async function saveMaterials(donemId, materials, branslar, fileMeta) {
  const id = String(donemId).trim();
  const now = nowIso();

  // Firestore belge kimliği "/" içeremez; uygun olmayan satırlar atlanır.
  const valid = [];
  let skipped = 0;
  materials.forEach(m => {
    const key = String(m.key === undefined || m.key === null ? '' : m.key).trim();
    if (!key || key.includes('/') || key === '.' || key === '..') { skipped++; return; }
    valid.push({ ...m, key });
  });

  const kayitlar = valid.map(m => ({
    key: m.key,
    sutKodu: m.sutKodu || '',
    tasinirKodu: m.tasinirKodu || '',
    tanim: m.tanim || '',
    smtKodu: m.smtKodu || '',
    branslar: Array.isArray(m.branslar) ? m.branslar : []
  }));

  let ozet = null;
  try {
    ozet = await listeOzetiYaz(id, kayitlar, branslar);
  } catch (e) {
    // Yeni koleksiyon yazılamıyorsa (kural yoksa) eski yöntemle devam et.
  }

  if (!ozet) {
    const oldSnap = await getDocs(malzemelerCol(id));
    const eski = new Map(oldSnap.docs.map(d => [d.id, d]));
    const writes = [];
    valid.forEach((m, i) => {
      const data = { ...kayitlar[i], order: i };
      const old = eski.get(m.key);
      if (old) {
        const o = old.data() || {};
        const ayni = o.key === data.key
          && o.sutKodu === data.sutKodu
          && o.tasinirKodu === data.tasinirKodu
          && o.tanim === data.tanim
          && o.smtKodu === data.smtKodu
          && Number(o.order) === i
          && JSON.stringify(Array.isArray(o.branslar) ? o.branslar : []) === JSON.stringify(data.branslar);
        eski.delete(m.key);
        if (ayni) return;
      }
      writes.push(b => b.set(doc(db, 'donemler', id, 'malzemeler', m.key), data));
    });
    const deletes = Array.from(eski.values()).map(d => b => b.delete(d.ref));
    await runBatches([...deletes, ...writes]);
  }

  const surum = ozet ? ozet.updatedAt : now;
  cacheYaz(MALZ_CACHE_PREFIX + id, { updatedAt: surum, cachedAt: Date.now(), materials: kayitlar.map(malzemeNesnesi) });

  await updateDoc(donemRef(id), {
    materialCount: valid.length,
    branslar: branslar || [],
    file: fileMeta && fileMeta.name ? fileMeta.name : '',
    updatedAt: surum,
    malzemeUpdatedAt: surum
  });

  await syncPublicData(id);
  logEkle('Excel', 'Yüklendi', (fileMeta && fileMeta.name) || '', `${valid.length} malzeme, ${skipped} atlandı`);
  return { success: true, count: valid.length, skipped, updatedAt: surum };
}

// Portal dokümanlarını (dönem adı + branş listesi) güncel tutar.
export async function syncPublicData(donemId) {
  const id = String(donemId).trim();
  const [donem, svcSnap] = await Promise.all([getDonem(id), getDocs(servislerCol(id))]);
  if (!donem) return;

  const surum = String(donem.malzemeUpdatedAt || donem.updatedAt || '');
  await runBatches(svcSnap.docs.map(s => b => {
    const token = s.data().token;
    if (!token) return;
    b.set(publicRef(token), {
      donemAd: donem.ad || '',
      aySure: Number(donem.aySure) || 0,
      branslar: donem.branslar || [],
      malzemeUpdatedAt: surum,
      uyeler: {
        [id]: {
          serviceId: s.id,
          ad: donem.ad || '',
          aySure: Number(donem.aySure) || 0,
          branslar: donem.branslar || [],
          malzemeUpdatedAt: surum
        }
      }
    }, { merge: true });
  }));
}

/* ---------------- Servis linki → liste (dönem) üyeliği ---------------- */
// Bir servis linki (token) birden çok listeye (döneme) bağlı olabilir:
//   publicData/{token} = {
//     name,
//     uyeler:   { donemId: { serviceId, ad, aySure, branslar } },
//     istekler: { donemId: { materialKey: { miktar, tarih } } }
//   }
// Bu yapıdan önceki (tek listeli) belgeler istekler'i doğrudan
// { materialKey: { miktar, tarih } } olarak tutar; aşağıdaki yardımcılar
// iki biçimi de okur.

function talepKaydi(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && ('miktar' in v || 'tarih' in v);
}

// Liste (dönem) kimlikleri Firestore alan yolu olarak da kullanılır; nokta içermez.
function donemKey(v) {
  return String(v === undefined || v === null ? '' : v).trim();
}

// publicData belgesinin bağlı olduğu listeler: [{ donemId, serviceId, ad, aySure, branslar }]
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
// Eski (düz) biçim, belgenin kendi döneminin anahtarına taşınır.
function tumIstekler(pub) {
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
  // Eski biçim: düz harita, yalnızca belgenin kendi dönemi için geçerlidir.
  const duz = Object.keys(istekler).every(k => talepKaydi(istekler[k]));
  if (!duz || donemKey(pub && pub.donemId) !== id) return {};
  return istekler;
}

function servisListeleri(data, donemId) {
  const list = Array.isArray(data && data.listeler) ? data.listeler.filter(Boolean).map(String) : [];
  if (!list.length && donemId) list.push(donemKey(donemId));
  return list;
}

/* ---------------- Servisler ---------------- */

export async function listServices(donemId) {
  const id = String(donemId).trim();
  const snap = await getDocs(servislerCol(id));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data(), listeler: servisListeleri(d.data(), id) }))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'tr'));
}

// donemIds verilmezse yalnızca bu döneme eklenir. Verilirse aynı servis linki
// (token) seçilen tüm listelerde geçerli olur.
// opts = { baslangic, bitis } → talebin geçerli olduğu tarih aralığı (boş = süresiz).
export async function addService(donemId, name, donemIds, opts = {}) {
  const ana = String(donemId).trim();
  const serviceName = String(name || '').trim();
  if (!serviceName) throw new Error('Servis adı boş olamaz');

  const { baslangic, bitis } = sureDogrula(opts.baslangic, opts.bitis);

  const liste = [];
  (Array.isArray(donemIds) ? donemIds : [ana]).forEach(v => {
    const x = donemKey(v);
    if (x && !liste.includes(x)) liste.push(x);
  });
  if (!liste.includes(ana)) liste.unshift(ana);

  const donemler = await Promise.all(liste.map(x => getDonem(x)));
  const token = randomToken(24);
  const now = nowIso();
  const uyeler = {};

  for (let i = 0; i < liste.length; i++) {
    const id = liste[i];
    const donem = donemler[i];
    if (!donem) continue;
    const serviceId = newId();
    await setDoc(doc(db, 'donemler', id, 'servisler', serviceId), {
      id: serviceId, name: serviceName, token, listeler: liste, baslangic, bitis, createdAt: now
    });
    uyeler[id] = {
      serviceId,
      ad: donem.ad || '',
      aySure: Number(donem.aySure) || 0,
      branslar: Array.isArray(donem.branslar) ? donem.branslar : [],
      malzemeUpdatedAt: String(donem.malzemeUpdatedAt || donem.updatedAt || '')
    };
  }

  const ilk = Object.keys(uyeler)[0] || ana;
  const ilkDonem = donemler[liste.indexOf(ilk)] || null;
  const ilkSurum = String((ilkDonem && (ilkDonem.malzemeUpdatedAt || ilkDonem.updatedAt)) || '');

  const ilkBas = bitisTimestamp(baslangic);
  const ilkBitis = bitisTimestamp(bitis);

  await setDoc(publicRef(token), {
    donemId: ilk,
    donemAd: (ilkDonem && ilkDonem.ad) || '',
    aySure: ilkDonem ? (Number(ilkDonem.aySure) || 0) : 0,
    serviceId: uyeler[ilk] ? uyeler[ilk].serviceId : '',
    name: serviceName,
    branslar: (ilkDonem && ilkDonem.branslar) || [],
    malzemeUpdatedAt: ilkSurum,
    uyeler,
    istekler: { [ilk]: {} },
    // Portal yazma izni bu alanlarla denetlenir (firestore.rules → sureGecerli).
    ...(ilkBas ? { istekBaslangic: ilkBas } : {}),
    ...(ilkBitis ? { istekBitis: ilkBitis } : {}),
    createdAt: now
  });

  for (const id of Object.keys(uyeler)) {
    await updateDoc(donemRef(id), { serviceCount: await countServices(id) });
  }

  logEkle('Servis', 'Eklendi', serviceName,
    `${Object.keys(uyeler).length} liste · ${token}` +
    (bitis ? ` · bitiş: ${bitis}` : ' · süresiz') +
    (baslangic ? ` · başlangıç: ${baslangic}` : ''));
  return { id: uyeler[ilk] ? uyeler[ilk].serviceId : '', name: serviceName, token, uyeler, listeler: Object.keys(uyeler) };
}

// Servis linkinin talebi kabul ettiği tarih aralığını günceller.
// Tarihler publicData'ya (kural denetimi) ve tüm listedeki servis kayıtlarına
// (panelde gösterim) birlikte yazılır.
export async function setServiceSure(token, sure = {}) {
  const t = String(token || '').trim().toLowerCase();
  const pref = publicRef(t);
  const snap = await getDoc(pref);
  if (!snap.exists()) throw new Error('Servis linki bulunamadı');

  const pub = snap.data() || {};
  let baslangic = sure.baslangic;
  let bitis = sure.bitis;
  if (baslangic === undefined) baslangic = dtYerelDeger(pub.istekBaslangic);
  if (bitis === undefined) bitis = dtYerelDeger(pub.istekBitis);
  ({ baslangic, bitis } = sureDogrula(baslangic, bitis));

  const bas = bitisTimestamp(baslangic);
  const bit = bitisTimestamp(bitis);

  await updateDoc(pref, {
    istekBaslangic: bas || deleteField(),
    istekBitis: bit || deleteField()
  });

  let sayi = 0;
  for (const u of hubUyeler(pub)) {
    if (!u.serviceId) continue;
    try {
      await updateDoc(doc(db, 'donemler', u.donemId, 'servisler', u.serviceId), { baslangic, bitis });
      sayi++;
    } catch (e) { /* kayıt kaldırılmış olabilir */ }
  }

  logEkle('Servis', 'Süre güncellendi', pub.name || t,
    (baslangic ? `başlangıç: ${baslangic}` : 'başlangıç: yok') + ' · ' +
    (bitis ? `bitiş: ${bitis}` : 'bitiş: yok') + ` · ${sayi} liste`);
  return { success: true, baslangic, bitis, guncellenen: sayi };
}

async function countServices(donemId) {
  const snap = await getDocs(servislerCol(donemId));
  return snap.size;
}

export async function renameService(donemId, serviceId, newName) {
  const id = String(donemId).trim();
  const name = String(newName || '').trim();
  if (!name) throw new Error('Servis adı boş olamaz');

  const svcRef = doc(db, 'donemler', id, 'servisler', String(serviceId));
  const snap = await getDoc(svcRef);
  if (!snap.exists()) throw new Error('Servis bulunamadı');

  await updateDoc(svcRef, { name });
  const token = snap.data().token;
  if (!token) return { success: true, name };

  // Aynı linke bağlı diğer listelerdeki kayıtlar da yenilenir.
  const pubSnap = await getDoc(publicRef(token));
  if (pubSnap.exists()) {
    for (const u of hubUyeler(pubSnap.data())) {
      if (u.donemId === id && u.serviceId === String(serviceId)) continue;
      try {
        await updateDoc(doc(db, 'donemler', u.donemId, 'servisler', u.serviceId), { name });
      } catch (e) { /* üyelik kaldırılmış olabilir */ }
    }
    await updateDoc(publicRef(token), { name });
  }
  logEkle('Servis', 'Yeniden adlandırıldı', name, `Eski ad: ${snap.data().name || ''}`);
  return { success: true, name };
}

// Servisin bağlı olduğu listeleri (dönemleri) günceller; link aynı kalır.
export async function setServiceDonemler(token, donemIds) {
  const t = String(token || '').trim().toLowerCase();
  const pref = publicRef(t);
  const snap = await getDoc(pref);
  if (!snap.exists()) throw new Error('Servis linki bulunamadı');

  const pub = snap.data() || {};
  const mevcut = hubUyeler(pub);
  const mevcutIds = mevcut.map(u => u.donemId);

  const istenen = [];
  (Array.isArray(donemIds) ? donemIds : []).forEach(v => {
    const x = donemKey(v);
    if (x && !istenen.includes(x)) istenen.push(x);
  });
  if (!istenen.length) throw new Error('En az bir liste seçilmelidir');

  const name = String(pub.name || '').trim();
  // Linkin tarih aralığı yeni eklenen listelere de taşınır.
  const pubBas = dtYerelDeger(pub.istekBaslangic);
  const pubBitis = dtYerelDeger(pub.istekBitis);
  const uyeler = {};
  mevcut.forEach(u => {
    uyeler[u.donemId] = {
      serviceId: u.serviceId, ad: u.ad, aySure: u.aySure, branslar: u.branslar,
      malzemeUpdatedAt: String(u.malzemeUpdatedAt || pub.malzemeUpdatedAt || '')
    };
  });

  // Yeni eklenen listeler
  for (const id of istenen) {
    if (uyeler[id] && uyeler[id].serviceId) continue;
    const donem = await getDonem(id);
    if (!donem) continue;
    const serviceId = newId();
    await setDoc(doc(db, 'donemler', id, 'servisler', serviceId), {
      id: serviceId, name, token: t, listeler: istenen, baslangic: pubBas, bitis: pubBitis, createdAt: nowIso()
    });
    uyeler[id] = {
      serviceId,
      ad: donem.ad || '',
      aySure: Number(donem.aySure) || 0,
      branslar: Array.isArray(donem.branslar) ? donem.branslar : [],
      malzemeUpdatedAt: String(donem.malzemeUpdatedAt || donem.updatedAt || '')
    };
  }

  // Çıkarılan listeler
  const istekler = tumIstekler(pub);
  for (const id of mevcutIds) {
    if (istenen.includes(id)) continue;
    const u = uyeler[id];
    if (u && u.serviceId) {
      try { await deleteDoc(doc(db, 'donemler', id, 'servisler', u.serviceId)); } catch (e) { /* yoksay */ }
      await updateDoc(donemRef(id), { serviceCount: await countServices(id) });
    }
    delete uyeler[id];
    delete istekler[id];
  }

  const kalan = Object.keys(uyeler);
  if (!kalan.length) throw new Error('En az bir liste seçilmelidir');

  // Her üye kayıt, linkin geçerli olduğu listeleri taşır (panelde gösterilir).
  for (const id of kalan) {
    try {
      await updateDoc(doc(db, 'donemler', id, 'servisler', uyeler[id].serviceId), { listeler: kalan });
    } catch (e) { /* yoksay */ }
  }

  await updateDoc(pref, { uyeler, istekler });
  logEkle('Servis', 'Listeler güncellendi', name || t, Object.keys(uyeler).join(', '));
  return { success: true, uyeler };
}

// Bu listeden servisi çıkarır. Link başka listelerde de geçerliyse belge silinmez;
// yalnızca bu listenin üyeliği ve talepleri kaldırılır. Son liste ise link silinir.
export async function deleteService(donemId, serviceId) {
  const id = String(donemId).trim();
  const svcRef = doc(db, 'donemler', id, 'servisler', String(serviceId));
  const snap = await getDoc(svcRef);
  if (snap.exists()) {
    const token = snap.data().token;
    await deleteDoc(svcRef);
    if (token) {
      const pref = publicRef(token);
      const pubSnap = await getDoc(pref);
      if (pubSnap.exists()) {
        const pub = pubSnap.data() || {};
        const istekler = tumIstekler(pub);
        delete istekler[id];
        const uyelerVar = !!(pub.uyeler && typeof pub.uyeler === 'object');
        const uyeler = { ...(uyelerVar ? pub.uyeler : {}) };
        delete uyeler[id];
        const kalan = Object.keys(uyeler);
        if (!kalan.length) {
          await deleteDoc(pref);
        } else {
          for (const k of kalan) {
            try {
              await updateDoc(doc(db, 'donemler', k, 'servisler', uyeler[k].serviceId), { listeler: kalan });
            } catch (e) { /* yoksay */ }
          }
          await updateDoc(pref, { uyeler, istekler });
        }
      }
    }
  }
  await updateDoc(donemRef(id), { serviceCount: await countServices(id) });
  logEkle('Servis', 'Silindi', (snap.exists() && snap.data().name) || serviceId, `Liste: ${id}`);
  return { success: true };
}

/* ---------------- Genel kayıt linki (kişi bazlı giriş) ---------------- */
// Tek link paylaşılır; kişi ilk girişte kendini tanımlar ve kendi talebini girer.
// Kişi, sistemde normal bir "servis" olarak temsil edilir (tip: 'kisi'),
// böylece istek/matris/yazdırma akışı değişmeden çalışır.

export async function createGenelLink(opts = {}) {
  const ad = String(opts.ad || '').trim();
  if (!ad) throw new Error('Link adı boş olamaz');
  const donemler = (Array.isArray(opts.donemler) ? opts.donemler : [])
    .map(v => String(v).trim()).filter(Boolean);
  if (!donemler.length) throw new Error('En az bir liste seçin');

  const baslangic = String(opts.baslangic || '').trim();
  const bitis = String(opts.bitis || '').trim();
  if (baslangic && bitis && new Date(bitis) <= new Date(baslangic)) {
    throw new Error('Bitiş zamanı başlangıçtan sonra olmalı');
  }
  const pin = String(opts.pin || '').trim();
  if (pin && !/^\d{4,6}$/.test(pin)) throw new Error('PIN 4-6 haneli sayı olmalı');

  const kod = randomToken(20);
  const donemVerisi = await Promise.all(donemler.map(id => getDonem(id)));
  const branslar = Array.from(new Set(
    donemVerisi.filter(Boolean).flatMap(d => (Array.isArray(d.branslar) ? d.branslar : []))
  )).sort((a, b) => a.localeCompare(b, 'tr'));

  await setDoc(genelLinkRef(kod), {
    kod,
    ad,
    birim: String(opts.birim || '').trim(),
    onayGerekli: opts.onayGerekli !== false,
    aktif: true,
    baslangic,
    bitis,
    pin,
    donemler,
    branslar,
    kisiler: {},
    createdAt: nowIso()
  });
  logEkle('Genel link', 'Oluşturuldu', ad,
    `${kod} · ${donemler.length} liste` + (bitis ? ` · bitiş: ${bitis}` : ' · süresiz'));
  return { kod, ad, baslangic, bitis, pin };
}

export async function listGenelLinkler() {
  const snap = await getDocs(collection(db, 'genelLinkler'));
  return snap.docs
    .map(d => ({ id: d.id, ...(d.data() || {}) }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getGenelLink(kod) {
  const k = String(kod || '').trim();
  if (!k) return null;
  const snap = await getDoc(genelLinkRef(k));
  return snap.exists() ? { id: snap.id, ...(snap.data() || {}) } : null;
}

export async function updateGenelLink(kod, patch = {}) {
  const data = {};
  if (patch.ad !== undefined) data.ad = String(patch.ad).trim();
  if (patch.birim !== undefined) data.birim = String(patch.birim).trim();
  if (patch.aktif !== undefined) data.aktif = !!patch.aktif;
  if (patch.onayGerekli !== undefined) data.onayGerekli = !!patch.onayGerekli;
  if (patch.donemler !== undefined) data.donemler = (patch.donemler || []).map(String);
  if (patch.baslangic !== undefined) data.baslangic = String(patch.baslangic || '').trim();
  if (patch.bitis !== undefined) data.bitis = String(patch.bitis || '').trim();
  if (patch.pin !== undefined) {
    const pin = String(patch.pin || '').trim();
    if (pin && !/^\d{4,6}$/.test(pin)) throw new Error('PIN 4-6 haneli sayı olmalı');
    data.pin = pin;
  }
  if (data.baslangic && data.bitis && new Date(data.bitis) <= new Date(data.baslangic)) {
    throw new Error('Bitiş zamanı başlangıçtan sonra olmalı');
  }
  if (!Object.keys(data).length) return { success: true };
  await updateDoc(genelLinkRef(kod), data);

  // Tarih aralığı değiştiyse tüm kişilerin portal belgelerine yay (kural bu alanları denetler).
  if (patch.bitis !== undefined || patch.baslangic !== undefined) await sureyiYay(kod);

  logEkle('Genel link', 'Güncellendi', kod,
    Object.keys(data).map(k => `${k}=${data[k] === '' ? '(boş)' : data[k]}`).join(' · '));
  return { success: true, ...data };
}

// Link tarih aralığını kişilerin portal belgelerine işler (kural bu alanları denetler).
async function sureyiYay(kod) {
  const link = await getGenelLink(kod);
  if (!link) return { success: true, guncellenen: 0 };
  const bas = bitisTimestamp(link.baslangic);
  const bit = bitisTimestamp(link.bitis);
  let sayi = 0;
  const kisiler = link.kisiler || {};
  for (const sid of Object.keys(kisiler)) {
    const token = kisiler[sid] && kisiler[sid].token;
    if (!token) continue;
    try {
      await updateDoc(publicRef(token), {
        istekBaslangic: bas || deleteField(),
        istekBitis: bit || deleteField()
      });
      sayi++;
    } catch (e) { /* yoksay */ }
  }
  return { success: true, guncellenen: sayi };
}

export async function deleteGenelLink(kod) {
  await deleteDoc(genelLinkRef(kod));
  logEkle('Genel link', 'Silindi', kod, 'Kişi bağlantıları kaldı');
  return { success: true };
}

// Portal: başvuru formu. Kimlik doğrulaması yoktur; yönetici onayı gerekir.
export async function submitKayitTalebi(talep = {}) {
  const kod = String(talep.kod || '').trim();
  const ad = String(talep.ad || '').trim();
  if (!kod) throw new Error('Link kodu eksik');
  if (ad.length < 3) throw new Error('Ad soyad en az 3 karakter olmalı');
  if (ad.length > 80) throw new Error('Ad soyad çok uzun');

  const rec = {
    kod,
    ad,
    unvan: String(talep.unvan || '').trim(),
    tip: talep.tip === 'dr' ? 'dr' : 'diger',
    brans: String(talep.brans || '').trim(),
    birim: String(talep.birim || '').trim(),
    durum: 'bekliyor',
    createdAt: nowIso()
  };
  const ref = await addDoc(kayitTalepCol(), rec);
  return { id: ref.id, ...rec };
}

export async function listKayitTalepleri() {
  const snap = await getDocs(query(kayitTalepCol(), where('durum', '==', 'bekliyor')));
  return snap.docs
    .map(d => ({ id: d.id, ...(d.data() || {}) }))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

export async function kayitReddet(talepId) {
  const id = String(talepId || '').trim();
  if (!id) throw new Error('Başvuru kimliği eksik');
  await deleteDoc(kayitTalepRef(id));
  return { success: true };
}

// Başvuruyu onaylar: kişiyi normal bir servis kaydı + kendi linki olarak oluşturur.
export async function kayitOnayla(talep) {
  const gelen = typeof talep === 'string' ? { id: talep } : (talep || {});
  const talepId = String(gelen.id || '').trim();
  let data = gelen;
  if (talepId && !gelen.kod) {
    const snap = await getDoc(kayitTalepRef(talepId));
    if (!snap.exists()) throw new Error('Başvuru bulunamadı');
    data = { id: talepId, ...(snap.data() || {}) };
  }

  const kod = String(data.kod || '').trim();
  const link = await getGenelLink(kod);
  if (!link) throw new Error('Genel link bulunamadı');
  if (link.aktif === false) throw new Error('Genel link kapalı');

  const ad = kisiAd(data);
  if (!ad.trim()) throw new Error('Ad soyad eksik');
  const token = randomToken(24);
  const serviceId = newId();
  const now = nowIso();
  const kisi = {
    unvan: String(data.unvan || '').trim(),
    brans: String(data.brans || '').trim(),
    birim: String(data.birim || link.birim || '').trim(),
    tip: data.tip === 'dr' ? 'dr' : 'diger'
  };
  const donemler = Array.isArray(link.donemler) ? link.donemler.map(String) : [];
  // Aynı kişi aynı branşta zaten varsa mükerrer kayıt açma.
  const mevcut = Object.values(link.kisiler || {}).find(k =>
    k && k.aktif !== false && aramaNormal(k.ad || '') === aramaNormal(ad) &&
    aramaNormal(k.brans || '') === aramaNormal(kisi.brans)
  );
  if (mevcut) throw new Error('Bu ad ve branşta bir kişi zaten var: ' + (mevcut.ad || ''));

  const uyeler = {};
  for (const donemId of donemler) {
    const donem = await getDonem(donemId);
    if (!donem) continue;
    await setDoc(doc(db, 'donemler', donemId, 'servisler', serviceId), {
      id: serviceId,
      name: ad,
      token,
      listeler: donemler,
      createdAt: now,
      tip: 'kisi',
      kisi,
      genelKod: kod
    });
    uyeler[donemId] = {
      serviceId,
      ad: donem.ad || '',
      aySure: Number(donem.aySure) || 0,
      branslar: Array.isArray(donem.branslar) ? donem.branslar : [],
      malzemeUpdatedAt: String(donem.malzemeUpdatedAt || donem.updatedAt || '')
    };
  }

  const ilk = Object.keys(uyeler)[0];
  if (!ilk) throw new Error('Bu link hiçbir listeye bağlı değil');

  await setDoc(publicRef(token), {
    donemId: ilk,
    donemAd: uyeler[ilk].ad,
    aySure: uyeler[ilk].aySure,
    serviceId,
    name: ad,
    branslar: uyeler[ilk].branslar,
    tip: 'kisi',
    kisi,
    genelKod: kod,
    istekBaslangic: bitisTimestamp(link.baslangic),
    istekBitis: bitisTimestamp(link.bitis),
    malzemeUpdatedAt: uyeler[ilk].malzemeUpdatedAt,
    uyeler,
    istekler: { [ilk]: {} },
    createdAt: now
  });

  await updateDoc(genelLinkRef(kod), {
    [`kisiler.${serviceId}`]: { ad, ...kisi, token, aktif: true, createdAt: now }
  });

  if (talepId) { try { await deleteDoc(kayitTalepRef(talepId)); } catch (e) { /* yoksay */ } }
  for (const donemId of Object.keys(uyeler)) {
    try { await updateDoc(donemRef(donemId), { serviceCount: await countServices(donemId) }); } catch (e) { /* yoksay */ }
  }

  logEkle('Genel link', 'Başvuru onaylandı', ad, `${kod} · ${kisi.brans || '—'} · ${kisi.birim || '—'}`);
  return { success: true, serviceId, token, ad, brans: kisi.brans, birim: kisi.birim, uyeler };
}

// Excel'den gelen satırları topluca kişiye çevirir (onay beklemeden).
// satirlar: [{ ad, unvan, tip, brans, birim }]
export async function topluKisiEkle(kod, satirlar, onProgress) {
  const link = await getGenelLink(kod);
  if (!link) throw new Error('Genel link bulunamadı');

  const donemler = (Array.isArray(link.donemler) ? link.donemler : []).map(String);
  if (!donemler.length) throw new Error('Bu link hiçbir listeye bağlı değil');
  const donemVerisi = await Promise.all(donemler.map(id => getDonem(id)));

  const mevcut = link.kisiler || {};
  const anahtarlar = new Set(Object.values(mevcut).map(k =>
    aramaNormal(String((k && k.ad) || '') + '|' + String((k && k.brans) || ''))));
  const yeni = {};
  const isler = [];
  const hatalar = [];
  const now = nowIso();
  const ts = bitisTimestamp(link.bitis);
  const basTs = bitisTimestamp(link.baslangic);
  let eklenen = 0, atlanan = 0;

  for (const satir of (satirlar || [])) {
    const adHam = String(satir.ad || '').trim();
    const unvan = String(satir.unvan || '').trim();
    const brans = String(satir.brans || '').trim();
    const birim = String(satir.birim || link.birim || '').trim();
    const tip = satir.tip === 'dr' ? 'dr' : 'diger';

    if (adHam.length < 3) { atlanan++; hatalar.push(`${adHam || '(boş)'}: ad soyad kısa`); continue; }
    if (!brans) { atlanan++; hatalar.push(`${adHam}: branş boş`); continue; }

    const kisi = { unvan, brans, birim, tip };
    const ad = kisiAd({ ...kisi, ad: adHam });
    const anahtar = aramaNormal(ad + '|' + brans);
    if (anahtarlar.has(anahtar)) { atlanan++; continue; }
    anahtarlar.add(anahtar);

    const serviceId = newId();
    const token = randomToken(24);
    const uyeler = {};

    donemler.forEach((donemId, i) => {
      const donem = donemVerisi[i];
      if (!donem) return;
      uyeler[donemId] = {
        serviceId,
        ad: donem.ad || '',
        aySure: Number(donem.aySure) || 0,
        branslar: Array.isArray(donem.branslar) ? donem.branslar : [],
        malzemeUpdatedAt: String(donem.malzemeUpdatedAt || donem.updatedAt || '')
      };
      isler.push(b => b.set(doc(db, 'donemler', donemId, 'servisler', serviceId), {
        id: serviceId, name: ad, token, listeler: donemler, createdAt: now,
        tip: 'kisi', kisi, genelKod: kod
      }));
    });

    const ilk = Object.keys(uyeler)[0];
    if (!ilk) { atlanan++; hatalar.push(`${adHam}: liste bulunamadı`); continue; }

    isler.push(b => b.set(publicRef(token), {
      donemId: ilk,
      donemAd: uyeler[ilk].ad,
      aySure: uyeler[ilk].aySure,
      serviceId,
      name: ad,
      branslar: uyeler[ilk].branslar,
      tip: 'kisi',
      kisi,
      genelKod: kod,
      istekBaslangic: basTs,
      istekBitis: ts,
      malzemeUpdatedAt: uyeler[ilk].malzemeUpdatedAt,
      uyeler,
      istekler: { [ilk]: {} },
      createdAt: now
    }));

    yeni[serviceId] = { ad, ...kisi, token, aktif: true, createdAt: now };
    eklenen++;
    if (typeof onProgress === 'function' && eklenen % 25 === 0) onProgress(eklenen);
  }

  if (!eklenen) return { eklenen, atlanan, hatalar };

  await runBatches(isler);
  await updateDoc(genelLinkRef(kod), { kisiler: { ...mevcut, ...yeni } });
  for (const donemId of donemler) {
    try { await updateDoc(donemRef(donemId), { serviceCount: await countServices(donemId) }); } catch (e) { /* yoksay */ }
  }
  logEkle('Genel link', 'Toplu kişi yükleme', link.ad || kod, `${eklenen} kişi eklendi, ${atlanan} atlandı`);
  return { eklenen, atlanan, hatalar };
}

export async function kisiDurumDegistir(kod, serviceId, aktif) {
  const link = await getGenelLink(kod);
  const kayit = link && link.kisiler ? link.kisiler[serviceId] : null;
  if (!link || !kayit) throw new Error('Kişi bulunamadı');

  for (const donemId of (link.donemler || [])) {
    try {
      await updateDoc(doc(db, 'donemler', String(donemId), 'servisler', String(serviceId)), { aktif: !!aktif });
    } catch (e) { /* yoksay */ }
  }
  await updateDoc(genelLinkRef(kod), { [`kisiler.${serviceId}.aktif`]: !!aktif });
  logEkle('Genel link', aktif ? 'Kişi etkinleştirildi' : 'Kişi pasifleştirildi', kayit.ad || serviceId, kod);
  return { success: true };
}

export async function kisiGuncelle(kod, serviceId, patch = {}) {
  const link = await getGenelLink(kod);
  const kayit = link && link.kisiler ? link.kisiler[serviceId] : null;
  if (!link || !kayit) throw new Error('Kişi bulunamadı');

  const kisi = {
    unvan: patch.unvan !== undefined ? String(patch.unvan).trim() : (kayit.unvan || ''),
    brans: patch.brans !== undefined ? String(patch.brans).trim() : (kayit.brans || ''),
    birim: patch.birim !== undefined ? String(patch.birim).trim() : (kayit.birim || ''),
    tip: (patch.tip !== undefined ? patch.tip : kayit.tip) === 'dr' ? 'dr' : 'diger'
  };
  const ad = kisiAd({ ...kisi, ad: patch.ad !== undefined ? patch.ad : kayit.ad });
  if (!ad.trim()) throw new Error('Ad soyad boş olamaz');

  for (const donemId of (link.donemler || [])) {
    try {
      await updateDoc(doc(db, 'donemler', String(donemId), 'servisler', String(serviceId)), { name: ad, kisi });
    } catch (e) { /* yoksay */ }
  }
  if (kayit.token) {
    try { await updateDoc(publicRef(kayit.token), { name: ad, kisi }); } catch (e) { /* yoksay */ }
  }
  await updateDoc(genelLinkRef(kod), {
    [`kisiler.${serviceId}`]: { ...kayit, ...kisi, ad, token: kayit.token || '' }
  });
  logEkle('Genel link', 'Kişi düzenlendi', ad, `${kisi.brans || '—'} · ${kisi.birim || '—'}`);
  return { success: true, ad, kisi };
}

export async function kisiSil(kod, serviceId) {
  const link = await getGenelLink(kod);
  if (!link) throw new Error('Genel link bulunamadı');
  const kayit = (link.kisiler && link.kisiler[serviceId]) || null;

  for (const donemId of (link.donemler || [])) {
    try { await deleteService(String(donemId), String(serviceId)); } catch (e) { /* yoksay */ }
  }
  if (kayit && kayit.token) {
    try { await deleteDoc(publicRef(kayit.token)); } catch (e) { /* yoksay */ }
  }
  await updateDoc(genelLinkRef(kod), { [`kisiler.${serviceId}`]: deleteField() });
  logEkle('Genel link', 'Kişi silindi', (kayit && kayit.ad) || serviceId, kod);
  return { success: true };
}

// Servis listesini kişi / servis olarak ayırır (panel görünümü için).
export function kisileriAyir(services) {
  const list = Array.isArray(services) ? services : [];
  return {
    servisler: list.filter(s => s.tip !== 'kisi'),
    kisiler: list.filter(s => s.tip === 'kisi')
  };
}

/* ---------------- Talepler ---------------- */

function emptyMaps() {
  return { requests: {}, requestInfo: {} };
}

function collectRequests(snaps, services, donemId) {
  const { requests, requestInfo } = emptyMaps();
  snaps.forEach((snap, i) => {
    const svc = services[i];
    if (!snap || !snap.exists()) return;
    const istekler = hubIstekler(snap.data(), donemId);
    Object.keys(istekler).forEach(key => {
      const rec = istekler[key] || {};
      const miktar = Number(rec.miktar) || 0;
      if (!miktar) return;
      if (!requests[key]) requests[key] = {};
      requests[key][svc.id] = miktar;
      if (!requestInfo[key]) requestInfo[key] = {};
      requestInfo[key][svc.id] = {
        miktar,
        tarih: rec.tarih || '',
        y: rec.y === true,
        e: rec.e === undefined || rec.e === null ? null : Number(rec.e)
      };
    });
  });
  return { requests, requestInfo };
}

// Yönetici tablosu için: dönemin tüm servislerinin talepleri
export async function listDonemRequests(donemId, services) {
  const id = String(donemId).trim();
  const list = services || await listServices(id);
  if (!list.length) return emptyMaps();
  const snaps = await Promise.all(list.map(s => getDoc(publicRef(s.token))));
  return collectRequests(snaps, list, id);
}

// Portal: token ile servis verisini okur
export async function getPublicData(token) {
  const t = String(token || '').trim().toLowerCase();
  if (!t) return null;
  const snap = await getDoc(publicRef(t));
  return snap.exists() ? { token: t, ...snap.data() } : null;
}

// Portal: canlı güncelleme
export function watchPublicData(token, cb) {
  const t = String(token || '').trim().toLowerCase();
  return onSnapshot(publicRef(t), snap => {
    cb(snap.exists() ? { token: t, ...snap.data() } : null);
  }, err => cb(null, err));
}

// Talebi yazar.
//
// ÖNEMLİ (eşzamanlılık): yalnızca TEK hücrenin alanı yazılır
// (istekler.<liste>.<malzeme>). Böylece birden çok bilgisayar aynı anda
// farklı malzemelere miktar girdiğinde birbirinin yazdığını EZMEZ.
// Ölçüm: tüm haritayı yazmak iki eşzamanlı kayıtta birini kaybediyordu;
// alan düzeyinde yazımda ikisi de korunuyor (8 paralel yazım: 8/8).
// Ayrıca yazma boyutu 3.570 kayıtlık harita yerine ~140 bayta iner.
//
// opts.yonetici: yönetici mi değiştirdi? (işaret hücrede tutulur, servis kendi
// miktarını yazdığında işaret kendiliğinden silinir — geçmiş tutulmaz.)
async function yazTalep(token, donemId, materialKey, miktar, opts = {}) {
  const ref = publicRef(token);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Servis linki bulunamadı');

  // Nokta içeren anahtarlar güvenli olsun diye alan yolu FieldPath ile kurulur.
  const alan = new FieldPath('istekler', donemKey(donemId), String(materialKey));

  if (miktar === null) {
    await updateDoc(ref, alan, deleteField());
    return null;
  }

  const kayit = { miktar: Number(miktar), tarih: nowIso() };
  // Kısa alanlar: "yönetici belirledi" işareti + önceki değer (kaçtan kaça).
  if (opts.yonetici) {
    kayit.y = true;
    const eski = Number(opts.eski);
    if (Number.isFinite(eski) && eski >= 0) kayit.e = eski;
  }

  await updateDoc(ref, alan, kayit);
  return kayit;
}

export async function saveRequestByToken(token, donemId, materialKey, miktar, opts) {
  const rec = await yazTalep(token, donemId, materialKey, miktar, opts);
  return { success: true, tarih: (rec && rec.tarih) || nowIso(), yonetici: !!(rec && rec.y) };
}

export async function deleteRequestByToken(token, donemId, materialKey) {
  await yazTalep(token, donemId, materialKey, null);
  return { success: true };
}

/* ---------------- Şartnameler (Firestore, parçalı) ---------------- */
// Firebase Storage ücretli plan (Blaze) gerektirdiği için şartname dosyaları
// Firestore'da parçalı base64 olarak saklanır: tamamen ücretsiz kotaya dahildir.
// Tek Firestore dokümanı 1 MiB olabildiği için dosya ~384 KB'lık parçalara bölünür.

const SART_CHUNK = 384 * 1024;           // base64 karakter sayısı (parça başına)
const SART_BATCH = 6;                    // aynı anda yazılan parça sayısı (~2.3 MB)
const SART_MAX_BYTES = 20 * 1024 * 1024; // tek dosya üst sınırı

// Firestore ücretsiz (Spark) kotası — panel bu değerlere göre doluluk gösterir
export const FIRESTORE_FREE_QUOTA = 1024 * 1024 * 1024; // 1 GiB

function normCode(code) {
  return String(code === undefined || code === null ? '' : code)
    .trim()
    .replace(/[\/\\#?%*:|"<>]/g, '-');
}

const sartMetaRef = code => doc(db, 'sartnameler', normCode(code));
const sartChunksCol = code => collection(db, 'sartnameler', normCode(code), 'parcalar');

// Şartname listesi tek indeks dokümanında tutulur: 548 dosya = 548 okuma yerine 1 okuma.
// Alan adında nokta vb. sorun çıkarmasın diye kod kodlanır; değerin içinde smtKodu zaten var.
const sartIndeksAnahtar = code => 'k_' + encodeURIComponent(normCode(code)).replace(/\./g, '%2E');

async function sartIndeksEkle(code, meta) {
  try {
    await setDoc(sartIndeksRef(), {
      [sartIndeksAnahtar(code)]: meta,
      updatedAt: nowIso()
    }, { merge: true });
  } catch (e) { /* kural yoksa yoksay */ }
}

async function sartIndeksSil(code) {
  try {
    await updateDoc(sartIndeksRef(), { [sartIndeksAnahtar(code)]: deleteField() });
  } catch (e) { /* yoksay */ }
}

function bytesToBase64(buf) {
  const bytes = new Uint8Array(buf);
  const step = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(out);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function readFileBuffer(file) {
  if (file && typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('Dosya okunamadı'));
    fr.readAsArrayBuffer(file);
  });
}

// İki dosya "aynı" mı? (ad + boyut + son değişiklik zamanı)
export function ayniDosyaMi(meta, file) {
  if (!meta || !file) return false;
  const mSize = Number(meta.size) || 0;
  const fSize = Number(file.size) || 0;
  if (!mSize || mSize !== fSize) return false;
  if (String(meta.fileName || '') !== String(file.name || '')) return false;
  const mLm = Number(meta.lastModified) || 0;
  const fLm = Number(file.lastModified) || 0;
  if (!mLm || !fLm) return false; // eski kayıt (bilgi yok) → bir kez yeniden yazılır
  return mLm === fLm;
}

// opts.skipIfSame: dosya zaten aynıysa hiç yazmaz (kota ve süre tasarrufu)
export async function uploadSartname(smtKodu, file, onProgress, opts) {
  const code = normCode(smtKodu);
  if (!code) throw new Error('SMT kodu boş');
  if (!file) throw new Error('Dosya seçilmedi');

  const size = Number(file.size) || 0;
  const lastModified = Number(file.lastModified) || 0;
  const atlaAyni = !!(opts && opts.skipIfSame);

  if (size > SART_MAX_BYTES) {
    throw new Error(`Dosya çok büyük (${(size / 1048576).toFixed(1)} MB). Tek dosya sınırı ${SART_MAX_BYTES / 1048576} MB — PDF'e çevirip küçültün.`);
  }

  const buf = await readFileBuffer(file);
  const b64 = bytesToBase64(buf);
  const total = Math.max(1, Math.ceil(b64.length / SART_CHUNK));

  // Eski parça sayısı meta'dan okunur; böylece dosya başına fazladan
  // koleksiyon sorgusu (bir okuma) yapılmaz. 400+ dosyalık klasörlerde
  // bu, kotayı ciddi biçimde korur.
  let eskiAdet = 0;
  let eskiMeta = null;
  try {
    const eski = await getDoc(sartMetaRef(code));
    if (eski.exists()) {
      eskiMeta = eski.data();
      eskiAdet = Math.max(0, Math.floor(Number(eskiMeta.chunks) || 0));
    }
  } catch (e) { /* meta okunamazsa yeni dosya gibi davran */ }

  // Aynı dosya zaten yüklüyse hiç yazma (0 yazma, 0 süre)
  if (atlaAyni && ayniDosyaMi(eskiMeta, { size, fileName: file.name, lastModified })) {
    if (typeof onProgress === 'function') onProgress(1, 1);
    return { ...eskiMeta, smtKodu: code, skipped: true };
  }

  // Yeni dosya daha kısaysa artık parçaları sil
  if (eskiAdet > total) {
    const silinecek = [];
    for (let j = total; j < eskiAdet; j++) {
      silinecek.push(b => b.delete(doc(db, 'sartnameler', code, 'parcalar', String(j))));
    }
    await runBatches(silinecek);
  }

  const meta = {
    smtKodu: code,
    fileName: String(file.name || (code + '.pdf')),
    contentType: file.type || 'application/pdf',
    size: size || (buf.byteLength || 0),
    lastModified,
    chunks: total,
    updatedAt: nowIso()
  };

  // Parçaları yaz; bilgi dokümanı SON parçayla aynı batch'te yazılır:
  // hem yarım yükleme listelenmez hem bir yazma işlemi tasarruf edilir.
  for (let i = 0; i < total; i += SART_BATCH) {
    const batch = writeBatch(db);
    const end = Math.min(i + SART_BATCH, total);
    for (let j = i; j < end; j++) {
      batch.set(doc(db, 'sartnameler', code, 'parcalar', String(j)), {
        i: j,
        data: b64.slice(j * SART_CHUNK, (j + 1) * SART_CHUNK)
      });
    }
    if (end === total) batch.set(sartMetaRef(code), meta);
    await batch.commit();
    if (typeof onProgress === 'function') onProgress(end, total);
  }

  await sartIndeksEkle(code, meta);
  return meta;
}

export async function getSartnameMeta(smtKodu) {
  const code = normCode(smtKodu);
  if (!code) return null;
  const snap = await getDoc(sartMetaRef(code));
  return snap.exists() ? { smtKodu: code, ...snap.data() } : null;
}

// Portal/yönetici: dosyayı indirir ve tarayıcıda açılabilir bir adres döner
export async function readSartname(smtKodu) {
  const code = normCode(smtKodu);
  const meta = await getSartnameMeta(code);
  if (!meta) return null;

  const total = Math.max(1, Number(meta.chunks) || 1);
  const snaps = await Promise.all(
    Array.from({ length: total }, (_, i) => getDoc(doc(db, 'sartnameler', code, 'parcalar', String(i))))
  );

  let b64 = '';
  snaps.forEach(s => { if (s.exists()) b64 += String(s.data().data || ''); });
  if (!b64) return null;

  const bytes = base64ToBytes(b64);
  const blob = new Blob([bytes], { type: meta.contentType || 'application/pdf' });
  return { meta, blob, url: URL.createObjectURL(blob) };
}

export async function listSartnameler() {
  const sirala = list => list.sort((a, b) =>
    String(a.smtKodu).localeCompare(String(b.smtKodu), 'tr', { numeric: true }));

  try {
    const idx = await getDoc(sartIndeksRef());
    if (idx.exists()) {
      const data = idx.data() || {};
      if (data.tamam === true) {
        const list = Object.keys(data)
          .filter(k => k.indexOf('k_') === 0)
          .map(k => data[k])
          .filter(v => v && v.smtKodu);
        return sirala(list);
      }
    }
  } catch (e) { /* kural yoksa tam taramaya düş */ }

  const snap = await getDocs(collection(db, 'sartnameler'));
  const list = sirala(snap.docs.map(d => ({ smtKodu: d.id, ...(d.data() || {}) })));

  // Bir sonraki açılışta tek okuma yetsin diye indeksi kur (yetki yoksa yoksay).
  try {
    const map = { tamam: true, updatedAt: nowIso() };
    list.forEach(s => { map[sartIndeksAnahtar(s.smtKodu)] = s; });
    await setDoc(sartIndeksRef(), map);
  } catch (e) { /* yoksay */ }

  return list;
}

// Firestore'da base64 ~%33 fazla yer kaplar; gerçek doluluk tahmini
export function tahminiDepolama(dosyalar) {
  const ham = (dosyalar || []).reduce((a, s) => a + (Number(s.size) || 0), 0);
  const dolu = Math.round(ham * 4 / 3);
  return {
    ham,
    dolu,
    oran: dolu / FIRESTORE_FREE_QUOTA,
    kalan: Math.max(0, FIRESTORE_FREE_QUOTA - dolu)
  };
}

export async function deleteSartname(smtKodu) {
  const code = normCode(smtKodu);
  if (!code) throw new Error('SMT kodu boş');
  const chunks = await getDocs(sartChunksCol(code));
  await runBatches([
    ...chunks.docs.map(d => b => b.delete(d.ref)),
    b => b.delete(sartMetaRef(code))
  ]);
  await sartIndeksSil(code);
  return { success: true };
}
