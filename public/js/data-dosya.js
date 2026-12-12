// ============================================================
// VERİ KATMANI — KURUM İÇİ DOSYA MODU (yerel sunucu)
// ============================================================
// Bu modül data.js ile BİREBİR aynı 53 fonksiyonu dışa aktarır; ancak
// Firestore yerine aynı klasörde çalışan Node sunucusuyla konuşur:
//
//     node veri-sunucu.js 8080  \\SUNUCU\Paylasim\dmo
//
// Kazanç: tarayıcı yalnızca kendi ağınızdaki adrese bağlanır. gstatic.com,
// firestore.googleapis.com veya *.web.app adreslerine HİÇ istek gitmez —
// kurum ağı bunları engelliyor olsa bile program çalışır.
//
// Eşzamanlılık: yazma işlemleri sunucuda tek kuyruktan geçer; 20 paralel
// yazımda kayıp yok (ölçüldü). Arayüzde de yalnızca değişen hücre gönderilir.
// ============================================================

import {
  kisiAd, sureDogrula, bitisMs, sureDoldu, dtYerelDeger, aySureDeger,
  malzemeNesnesi, cacheOku, cacheYaz, cacheSil, donemKey,
  hubUyeler, hubIstekler, servisListeleri, kisileriAyir,
  normCode, ayniDosyaMi, tahminiDepolama,
  MALZ_CACHE_PREFIX, FIRESTORE_FREE_QUOTA
} from './veri-ortak.js';
import { nowIso } from './util.js';

// Ortak yardımcılar aynen yeniden dışa aktarılır (çağıranlar farkı görmez).
export {
  kisiAd, dtYerelDeger, bitisMs, sureDoldu, hubUyeler, hubIstekler,
  kisileriAyir, tahminiDepolama, ayniDosyaMi, FIRESTORE_FREE_QUOTA
};

const API = '/api';
const SART_MAX_BYTES = 20 * 1024 * 1024; // tek dosya üst sınırı

/* ---------------- HTTP yardımcıları ---------------- */

async function iste(yol, secenek = {}) {
  const { yontem = 'GET', govde, basliklar, ham } = secenek;
  const h = { ...(basliklar || {}) };
  let body;
  if (ham !== undefined) {
    body = ham;
  } else if (govde !== undefined) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(govde);
  }
  let yanit;
  try {
    yanit = await fetch(API + yol, { method: yontem, headers: h, body, credentials: 'same-origin' });
  } catch (e) {
    const err = new Error('Sunucuya ulaşılamadı. Yerel sunucu programı çalışıyor mu? (' + API + ')');
    err.code = 'network';
    throw err;
  }
  const metin = await yanit.text();
  let veri = null;
  try { veri = metin ? JSON.parse(metin) : null; } catch (e) { veri = metin; }
  if (!yanit.ok) {
    const err = new Error((veri && veri.hata) || ('Sunucu hatası (' + yanit.status + ')'));
    err.code = yanit.status === 401 ? 'unauthenticated'
      : (yanit.status === 403 ? 'permission-denied' : 'http-' + yanit.status);
    err.status = yanit.status;
    throw err;
  }
  return veri;
}

const q = v => encodeURIComponent(String(v === undefined || v === null ? '' : v));

// Dosya modunda "geçerlilik zamanı" düz metin olarak saklanır (datetime-local).
export function bitisTimestamp(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : s;
}

// Sunucudaki zaman kilidi zaten denetler; istemci tarafı hatası aynen korunur.
export function firebaseHata(err) {
  const code = String((err && (err.code || err.name)) || '');
  const msg = String((err && err.message) || err || '');
  if (code === 'network' || /yerel sunucu/i.test(msg)) {
    return 'Yerel sunucuya bağlanılamadı.\n' +
           'Sunucu bilgisayarda "npm run veri" çalışıyor mu ve bu bilgisayar aynı ağda mı?';
  }
  if (code === 'unauthenticated') {
    return 'Yönetici oturumu sona ermiş. Sayfayı yenileyip tekrar giriş yapın.';
  }
  if (code === 'permission-denied') return msg || 'Bu işlem için yetki yok.';
  return msg || 'Bilinmeyen hata';
}

/* ---------------- Yönetici oturumu ---------------- */

export async function pingAdmin() {
  const v = await iste('/durum');
  if (!v || !v.girisli) {
    const err = new Error('Yönetici girişi gerekli');
    err.code = 'unauthenticated';
    throw err;
  }
  return true;
}

/* ---------------- Dönemler ---------------- */

export async function listDonemler() {
  const v = await iste('/donemler');
  return (v?.donemler || [])
    .slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getDonem(id) {
  try {
    const v = await iste('/donem/' + q(String(id).trim()));
    return v?.donem || null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

/* ---------------- Değişiklik günlüğü ---------------- */
// Sunucu, her değiştirme işlemini kendisi günlüğe yazar. İstemciden ayrıca
// kayıt göndermek aynı işlemi iki kez yazardı; bu yüzden burada sadece
// çağıranın beklediği nesne döndürülür.
export function logEkle(tip, islem, hedef, detay) {
  return {
    zaman: nowIso(),
    kullanici: 'yönetici',
    tip: String(tip || ''),
    islem: String(islem || ''),
    hedef: String(hedef || ''),
    detay: String(detay || '')
  };
}

export async function listLog(adet = 300) {
  const v = await iste('/gunluk?adet=' + q(Math.max(1, Math.min(1000, Number(adet) || 300))));
  return (v?.kayitlar || []).map((k, i) => ({ id: 'g' + i, ...k }));
}

/* ---------------- Stok / İD hafızası ---------------- */

export async function getStokHafiza() {
  const v = await iste('/stok');
  const stok = v?.stok;
  if (!stok || !Object.keys(stok).length) return null;
  return { map: stok, updatedAt: '' };
}

export async function saveStokHafiza(map) {
  const temiz = {};
  Object.keys(map || {}).forEach(k => {
    const v = map[k];
    if (!k || !v || !v.id) return;
    temiz[k] = { id: String(v.id), kaynak: String(v.kaynak || 'stok') };
  });
  await iste('/stok', { yontem: 'PUT', govde: { stok: temiz } });
  return { success: true, count: Object.keys(temiz).length };
}

/* ---------------- Dönem işlemleri ---------------- */

export async function createDonem(ad, opts = {}) {
  const name = String(ad || '').trim();
  if (!name) throw new Error('Dönem adı boş olamaz');
  const v = await iste('/donem', { yontem: 'POST', govde: { ad: name, aySure: aySureDeger(opts.aySure) } });
  const d = v?.donem || {};
  return { id: d.id, ad: d.ad || name, aySure: Number(d.aySure) || 0 };
}

export async function updateDonem(donemId, patch = {}) {
  const id = String(donemId).trim();
  const govde = {};
  if (patch.ad !== undefined) {
    const ad = String(patch.ad).trim();
    if (!ad) throw new Error('Dönem adı boş olamaz');
    govde.ad = ad;
  }
  if (patch.aySure !== undefined) govde.aySure = aySureDeger(patch.aySure);
  if (!Object.keys(govde).length) return { success: true };
  const v = await iste('/donem/' + q(id), { yontem: 'PATCH', govde });
  return { success: true, ...(v?.donem || govde) };
}

export async function deleteDonem(donemId) {
  const id = String(donemId).trim();
  await iste('/donem/' + q(id), { yontem: 'DELETE' });
  cacheSil(MALZ_CACHE_PREFIX + id);
  return { success: true };
}

/* ---------------- Malzemeler ---------------- */

export async function listMaterials(donemId, opts = {}) {
  const id = String(donemId).trim();
  const istenen = String((opts && opts.updatedAt) || '');
  const cacheKey = MALZ_CACHE_PREFIX + id;
  const cached = cacheOku(cacheKey);

  if (cached && Array.isArray(cached.materials)) {
    if (istenen && cached.updatedAt === istenen) return cached.materials;
    if (!istenen && cached.updatedAt && (Date.now() - Number(cached.cachedAt || 0)) < 10 * 60 * 1000) {
      return cached.materials;
    }
  }

  const v = await iste('/donem/' + q(id) + '/malzemeler');
  const materials = (v?.malzemeler || []).map(malzemeNesnesi);
  cacheYaz(cacheKey, { updatedAt: String(istenen || v?.updatedAt || ''), cachedAt: Date.now(), materials });
  return materials;
}

export async function saveMaterials(donemId, materials, branslar, fileMeta) {
  const id = String(donemId).trim();
  const kayitlar = [];
  let skipped = 0;
  (materials || []).forEach(m => {
    const key = String(m.key === undefined || m.key === null ? '' : m.key).trim();
    if (!key) { skipped++; return; }
    kayitlar.push({
      key,
      sutKodu: m.sutKodu || '',
      tasinirKodu: m.tasinirKodu || '',
      tanim: m.tanim || '',
      smtKodu: m.smtKodu || '',
      branslar: Array.isArray(m.branslar) ? m.branslar : []
    });
  });

  const v = await iste('/donem/' + q(id) + '/malzemeler', {
    yontem: 'POST',
    govde: { malzemeler: kayitlar, branslar: branslar || [], dosya: (fileMeta && fileMeta.name) || '' }
  });
  const surum = v?.updatedAt || nowIso();
  cacheYaz(MALZ_CACHE_PREFIX + id, {
    updatedAt: surum, cachedAt: Date.now(), materials: kayitlar.map(malzemeNesnesi)
  });
  return { success: true, count: kayitlar.length, skipped, updatedAt: surum };
}

// Portal verisi sunucuda anlık hesaplanır; yayınlanacak ayrı belge yoktur.
export async function syncPublicData() { return undefined; }

/* ---------------- Servisler ---------------- */

export async function listServices(donemId) {
  const id = String(donemId).trim();
  const v = await iste('/donem/' + q(id) + '/servisler');
  return (v?.servisler || [])
    .map(s => ({ ...s, id: s.id || s.token, listeler: servisListeleri(s, id) }))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'tr'));
}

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

  const v = await iste('/donem/' + q(ana) + '/servisler', {
    yontem: 'POST',
    govde: { ad: serviceName, listeler: liste, baslangic, bitis }
  });
  const s = v?.servis || {};
  return {
    id: s.id || s.token || '',
    name: s.name || serviceName,
    token: s.token || '',
    uyeler: {},
    listeler: s.listeler || liste
  };
}

export async function setServiceSure(token, sure = {}) {
  const t = String(token || '').trim().toLowerCase();
  const mevcut = await iste('/servis/' + q(t));
  const s = mevcut?.servis || {};
  let baslangic = sure.baslangic === undefined ? String(s.baslangic || '') : sure.baslangic;
  let bitis = sure.bitis === undefined ? String(s.bitis || '') : sure.bitis;
  ({ baslangic, bitis } = sureDogrula(baslangic, bitis));
  await iste('/servis/' + q(t), { yontem: 'PATCH', govde: { baslangic, bitis } });
  return { success: true, baslangic, bitis };
}

export async function renameService(donemId, serviceId, newName) {
  const name = String(newName || '').trim();
  if (!name) throw new Error('Servis adı boş olamaz');
  await iste('/servis/' + q(String(serviceId)), { yontem: 'PATCH', govde: { name } });
  return { success: true, name };
}

export async function setServiceDonemler(token, donemIds) {
  const t = String(token || '').trim().toLowerCase();
  const istenen = [];
  (Array.isArray(donemIds) ? donemIds : []).forEach(v => {
    const x = donemKey(v);
    if (x && !istenen.includes(x)) istenen.push(x);
  });
  if (!istenen.length) throw new Error('En az bir liste seçilmelidir');
  const v = await iste('/servis/' + q(t), { yontem: 'PATCH', govde: { listeler: istenen } });
  return { success: true, listeler: v?.servis?.listeler || istenen };
}

// Firestore'da servis her listede ayrı kayıttır; burada tek kayıt "listeler"
// dizisi taşır. Bu yüzden bu listeden çıkarma = listeler'den düşürme,
// son liste de kalkarsa kaydı tamamen silme.
export async function deleteService(donemId, serviceId) {
  const id = String(donemId).trim();
  const sid = String(serviceId);
  let s = null;
  try {
    s = (await iste('/servis/' + q(sid)))?.servis || null;
  } catch (e) {
    if (e.status === 404) return { success: true };   // zaten silinmiş
    throw e;
  }
  const kalan = (s.listeler || []).filter(x => String(x) !== id);
  if (!kalan.length) {
    await iste('/servis/' + q(sid), { yontem: 'DELETE' });
  } else {
    await iste('/servis/' + q(sid), { yontem: 'PATCH', govde: { listeler: kalan } });
  }
  return { success: true };
}

/* ---------------- Genel kayıt linki ---------------- */

export async function createGenelLink(opts = {}) {
  const ad = String(opts.ad || '').trim();
  if (!ad) throw new Error('Link adı boş olamaz');
  const donemler = (Array.isArray(opts.donemler) ? opts.donemler : []).map(v => String(v).trim()).filter(Boolean);
  if (!donemler.length) throw new Error('En az bir liste seçin');
  const pin = String(opts.pin || '').trim();
  if (pin && !/^\d{4,6}$/.test(pin)) throw new Error('PIN 4-6 haneli sayı olmalı');

  const v = await iste('/genel-linkler', {
    yontem: 'POST',
    govde: {
      ad, birim: String(opts.birim || '').trim(), onayGerekli: opts.onayGerekli !== false,
      baslangic: String(opts.baslangic || '').trim(), bitis: String(opts.bitis || '').trim(),
      pin, donemler
    }
  });
  const l = v?.link || {};
  return { kod: l.kod, ad: l.ad || ad, baslangic: l.baslangic || '', bitis: l.bitis || '', pin: l.pin || '' };
}

export async function listGenelLinkler() {
  const v = await iste('/genel-linkler');
  return (v?.linkler || [])
    .map(l => ({ ...l, id: l.kod }))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function getGenelLink(kod) {
  const k = String(kod || '').trim();
  if (!k) return null;
  try {
    const v = await iste('/genel-linkler/' + q(k));
    const l = v?.link;
    return l ? { ...l, id: l.kod } : null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function updateGenelLink(kod, patch = {}) {
  const govde = {};
  if (patch.ad !== undefined) govde.ad = String(patch.ad).trim();
  if (patch.birim !== undefined) govde.birim = String(patch.birim).trim();
  if (patch.aktif !== undefined) govde.aktif = !!patch.aktif;
  if (patch.onayGerekli !== undefined) govde.onayGerekli = !!patch.onayGerekli;
  if (patch.donemler !== undefined) govde.donemler = (patch.donemler || []).map(String);
  if (patch.baslangic !== undefined) govde.baslangic = String(patch.baslangic || '').trim();
  if (patch.bitis !== undefined) govde.bitis = String(patch.bitis || '').trim();
  if (patch.pin !== undefined) {
    const pin = String(patch.pin || '').trim();
    if (pin && !/^\d{4,6}$/.test(pin)) throw new Error('PIN 4-6 haneli sayı olmalı');
    govde.pin = pin;
  }
  if (!Object.keys(govde).length) return { success: true };
  await iste('/genel-linkler/' + q(kod), { yontem: 'PATCH', govde });
  return { success: true, ...govde };
}

export async function deleteGenelLink(kod) {
  await iste('/genel-linkler/' + q(kod), { yontem: 'DELETE' });
  return { success: true };
}

// Portal: başvuru formu (kimlik doğrulaması yok, sunucu süre/PIN denetler).
export async function submitKayitTalebi(talep = {}) {
  const kod = String(talep.kod || '').trim();
  const ad = String(talep.ad || '').trim();
  if (!kod) throw new Error('Link kodu eksik');
  if (ad.length < 3) throw new Error('Ad soyad en az 3 karakter olmalı');
  if (ad.length > 80) throw new Error('Ad soyad çok uzun');
  const v = await iste('/genel/' + q(kod) + '/basvuru', {
    yontem: 'POST',
    govde: {
      ad,
      unvan: String(talep.unvan || '').trim(),
      tip: talep.tip === 'dr' ? 'dr' : 'diger',
      brans: String(talep.brans || '').trim(),
      birim: String(talep.birim || '').trim(),
      pin: String(talep.pin || '')
    }
  });
  return v?.talep || null;
}

// Genel link portalının kimliksiz okuması (formu çizmek için).
export async function genelLinkOku(kod) {
  try {
    const v = await iste('/genel/' + q(kod));
    const l = v?.link;
    return l ? { ...l, id: l.kod } : null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function listKayitTalepleri() {
  const v = await iste('/kayit-talepleri');
  return (v?.talepler || [])
    .filter(t => t.durum === 'bekliyor')
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

export async function kayitReddet(talepId) {
  const id = String(talepId || '').trim();
  if (!id) throw new Error('Başvuru kimliği eksik');
  await iste('/kayit-talepleri/' + q(id), { yontem: 'DELETE' });
  return { success: true };
}

export async function kayitOnayla(talep) {
  const gelen = typeof talep === 'string' ? { id: talep } : (talep || {});
  const talepId = String(gelen.id || '').trim();
  if (!talepId) throw new Error('Başvuru kimliği eksik');
  const v = await iste('/kayit-talepleri/' + q(talepId) + '/onay', { yontem: 'POST', govde: {} });
  const k = v?.kisi || {};
  return { success: true, serviceId: k.token || '', token: k.token || '', ad: k.ad || '', brans: k.brans || '', birim: k.birim || '' };
}

export async function topluKisiEkle(kod, satirlar, onProgress) {
  const liste = Array.isArray(satirlar) ? satirlar : [];
  const v = await iste('/genel-linkler/' + q(kod) + '/kisiler', { yontem: 'POST', govde: { satirlar: liste } });
  const eklenen = Number(v?.eklenen) || 0;
  const atlanan = Array.isArray(v?.atlanan) ? v.atlanan : [];
  if (typeof onProgress === 'function') onProgress(liste.length);
  return { eklenen, atlanan: atlanan.length, hatalar: atlanan.map(a => (a.ad || '') + ': ' + (a.neden || '')) };
}

export async function kisiDurumDegistir(kod, serviceId, aktif) {
  await iste('/genel-linkler/' + q(kod) + '/kisiler/' + q(serviceId), { yontem: 'PATCH', govde: { aktif: !!aktif } });
  return { success: true };
}

export async function kisiGuncelle(kod, serviceId, patch = {}) {
  const govde = {};
  ['ad', 'unvan', 'brans', 'birim', 'tip'].forEach(k => { if (patch[k] !== undefined) govde[k] = patch[k]; });
  const v = await iste('/genel-linkler/' + q(kod) + '/kisiler/' + q(serviceId), { yontem: 'PATCH', govde });
  const k = v?.kisi || {};
  return { success: true, ad: k.ad || '', kisi: { unvan: k.unvan || '', brans: k.brans || '', birim: k.birim || '', tip: k.tip || 'diger' } };
}

export async function kisiSil(kod, serviceId) {
  await iste('/genel-linkler/' + q(kod) + '/kisiler/' + q(serviceId), { yontem: 'DELETE' });
  return { success: true };
}

/* ---------------- Talepler (yönetici matrisi) ---------------- */

export async function listDonemRequests(donemId, services) {
  const id = String(donemId).trim();
  const v = await iste('/donem/' + q(id) + '/istekler');
  return { requests: v?.requests || {}, requestInfo: v?.requestInfo || {} };
}

/* ---------------- Portal (servis) ---------------- */

export async function getPublicData(token) {
  const t = String(token || '').trim().toLowerCase();
  if (!t) return null;
  try {
    const v = await iste('/portal/' + q(t));
    return v ? { token: t, ...v } : null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// Portal: canlı güncelleme. Sunucu Server-Sent Events yayını yapar; bağlantı
// koparsa 25 sn'de bir yoklamaya düşer. Dönüş değeri aboneliği kapatır.
export function watchPublicData(token, cb) {
  const t = String(token || '').trim().toLowerCase();
  let kapali = false;
  let es = null;
  let zaman = null;
  let sonImza = '';

  const imza = v => JSON.stringify(v || null);

  const yokla = async () => {
    if (kapali) return;
    try {
      const v = await getPublicData(t);
      const y = imza(v);
      if (y !== sonImza) { sonImza = y; cb(v); }
    } catch (e) {
      if (e.status === 404) { sonImza = 'null'; cb(null); }
      else cb(null, e);
    }
  };

  const yoklamaBaslat = () => {
    if (zaman || kapali) return;
    zaman = setInterval(yokla, 25000);
  };

  yokla();

  try {
    es = new EventSource(API + '/olaylar');
    es.onmessage = ev => {
      if (kapali) return;
      let olay = null;
      try { olay = JSON.parse(ev.data); } catch (e) { return; }
      if (!olay) return;
      const ilgili = olay.token === t
        || olay.tip === 'malzeme'
        || olay.tip === 'donem'
        || olay.tip === 'servis';
      if (ilgili) yokla();
    };
    es.onerror = () => { yoklamaBaslat(); };
  } catch (e) {
    yoklamaBaslat();
  }

  return () => {
    kapali = true;
    try { if (es) es.close(); } catch (e) { /* yoksay */ }
    if (zaman) { clearInterval(zaman); zaman = null; }
  };
}

// Talebi yazar. Sunucu tek hücreyi günceller (eşzamanlı yazımda kayıp olmaz).
// opts.yonetici → hücreye "yönetici belirledi" işareti + önceki değer eklenir.
export async function saveRequestByToken(token, donemId, materialKey, miktar, opts) {
  const govde = {
    donemId: String(donemId),
    materialKey: String(materialKey),
    miktar: miktar === null ? null : Number(miktar)
  };
  if (opts && opts.yonetici) {
    govde.yonetici = true;
    const eski = Number(opts.eski);
    if (Number.isFinite(eski) && eski >= 0) govde.eski = eski;
  }
  const v = await iste('/portal/' + q(token) + '/istek', { yontem: 'POST', govde });
  if (miktar === null) return null;
  return { miktar: Number(miktar), tarih: v?.tarih || nowIso(), y: !!v?.y, e: govde.eski };
}

export async function deleteRequestByToken(token, donemId, materialKey) {
  await saveRequestByToken(token, donemId, materialKey, null);
  return { success: true };
}

/* ---------------- Şartnameler (gerçek dosya) ---------------- */

export async function uploadSartname(smtKodu, file, onProgress, opts) {
  const code = normCode(smtKodu);
  if (!code) throw new Error('SMT kodu boş');
  if (!file) throw new Error('Dosya seçilmedi');

  const size = Number(file.size) || 0;
  if (size > SART_MAX_BYTES) {
    throw new Error(`Dosya çok büyük (${(size / 1048576).toFixed(1)} MB). Tek dosya sınırı ${SART_MAX_BYTES / 1048576} MB.`);
  }

  if (opts && opts.skipIfSame) {
    const mevcut = await getSartnameMeta(code);
    if (ayniDosyaMi(mevcut, file)) {
      if (typeof onProgress === 'function') onProgress(1, 1);
      return { ...mevcut, smtKodu: code, skipped: true };
    }
  }

  const v = await iste('/sartnameler', {
    yontem: 'POST',
    ham: file,
    basliklar: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-SMT-Kodu': code,
      'X-Dosya-Adi': encodeURIComponent(file.name || code + '.pdf'),
      'X-Degisti': String(Number(file.lastModified) || 0)
    }
  });
  if (typeof onProgress === 'function') onProgress(1, 1);
  return v?.kayit || null;
}

export async function getSartnameMeta(smtKodu) {
  const code = normCode(smtKodu);
  if (!code) return null;
  try {
    const v = await iste('/sartnameler/' + q(code));
    return v?.kayit ? { smtKodu: code, ...v.kayit } : null;
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

export async function readSartname(smtKodu) {
  const code = normCode(smtKodu);
  const meta = await getSartnameMeta(code);
  if (!meta) return null;
  const yanit = await fetch('/api/sartname/' + q(code), { credentials: 'same-origin' });
  if (!yanit.ok) return null;
  const blob = await yanit.blob();
  return { meta, blob, url: URL.createObjectURL(blob) };
}

export async function listSartnameler() {
  const v = await iste('/sartnameler');
  return (v?.liste || [])
    .filter(s => s && s.smtKodu)
    .sort((a, b) => String(a.smtKodu).localeCompare(String(b.smtKodu), 'tr', { numeric: true }));
}

// Dosya modunda base64 yok: doluluk = gerçek dosya boyutu (ortak fonksiyon
// katsayı verilmediğinde ham boyutu kullanır).

export async function deleteSartname(smtKodu) {
  const code = normCode(smtKodu);
  if (!code) throw new Error('SMT kodu boş');
  await iste('/sartnameler/' + q(code), { yontem: 'DELETE' });
  return { success: true };
}
