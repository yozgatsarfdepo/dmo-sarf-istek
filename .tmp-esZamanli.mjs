const KEY = 'AIzaSyCQH8ak0UCJI0HZuVlD_NTVZbK-xbveeX0';
const BASE = 'https://firestore.googleapis.com/v1/projects/dmo-sarf-ist/databases/(default)/documents';
const TOKEN = 'zz-conc-test-1';
const DONEM = 'zzdonem';

const admin = await (async () => {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'yozgatsarfdepo@gmail.com', password: 'Sarf123456.', returnSecureToken: true }),
  });
  const j = await r.json();
  return { Authorization: `Bearer ${j.idToken}`, 'Content-Type': 'application/json' };
})();

// 1) Test belgesi oluştur
await fetch(`${BASE}/publicData/${TOKEN}?key=${KEY}`, {
  method: 'PATCH', headers: admin,
  body: JSON.stringify({ fields: {
    donemId: { stringValue: DONEM }, serviceId: { stringValue: 'zzsvc' }, name: { stringValue: 'ZZ Conc Test' },
    istekler: { mapValue: { fields: { [DONEM]: { mapValue: { fields: {} } } } } }
  } }),
});
console.log('belge olusturuldu');

const oku = async () => {
  const j = await (await fetch(`${BASE}/publicData/${TOKEN}?key=${KEY}`)).json();
  const d = j.fields?.istekler?.mapValue?.fields?.[DONEM]?.mapValue?.fields || {};
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.mapValue?.fields?.miktar?.integerValue]));
};

// 2) TEK ALAN yazımı (kurallardan geçiyor mu?) — portal gibi kimliksiz
const tekAlanYaz = async (malzeme, miktar) => {
  const body = { fields: { istekler: { mapValue: { fields: {
    [DONEM]: { mapValue: { fields: { [malzeme]: { mapValue: { fields: { miktar: { integerValue: String(miktar) }, tarih: { stringValue: new Date().toISOString() } } } } } } }
  } } } } };
  const res = await fetch(`${BASE}/publicData/${TOKEN}?key=${KEY}&updateMask.fieldPaths=istekler.${DONEM}.${malzeme}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status, mesaj: res.ok ? '' : (await res.text()).slice(0, 120) };
};

// 3) TAM HARİTA yazımı (mevcut kodun yaptığı) — çakışma testi
const tamHaritaYaz = async (harita) => {
  const alanlar = {};
  for (const [k, v] of Object.entries(harita)) alanlar[k] = { mapValue: { fields: { miktar: { integerValue: String(v) } } } };
  const body = { fields: { istekler: { mapValue: { fields: { [DONEM]: { mapValue: { fields: alanlar } } } } } } };
  const res = await fetch(`${BASE}/publicData/${TOKEN}?key=${KEY}&updateMask.fieldPaths=istekler`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { ok: res.ok, status: res.status };
};

const sonuc = {};

sonuc.tekAlan = await tekAlanYaz('m1', 5);
sonuc.tekAlanSonrasi = await oku();

// 4) Çakışma: iki bilgisayar AYNI ANDA farklı malzemeye tam harita yazıyor
const temiz = async () => {
  await fetch(`${BASE}/publicData/${TOKEN}?key=${KEY}&updateMask.fieldPaths=istekler`, {
    method: 'PATCH', headers: admin,
    body: JSON.stringify({ fields: { istekler: { mapValue: { fields: { [DONEM]: { mapValue: { fields: {} } } } } } } }),
  });
};
await temiz();

// Bilgisayar A tam haritayı okuyup m1=10 yazıyor; Bilgisayar B aynı anda m2=20 yazıyor
const [a, b] = await Promise.all([
  tamHaritaYaz({ m1: 10 }),
  tamHaritaYaz({ m2: 20 }),
]);
sonuc.tamHaritaCakisma = { a: a.status, b: b.status, sonuc: await oku() };

// 5) Alan düzeyinde aynı senaryo
await temiz();
const [c, d] = await Promise.all([
  tekAlanYaz('m1', 10),
  tekAlanYaz('m2', 20),
]);
sonuc.tekAlanCakisma = { c: c.status, d: d.status, sonuc: await oku() };

// 6) 8 paralel yazım (farklı malzeme)
await temiz();
const paralel = await Promise.all(Array.from({ length: 8 }, (_, i) => tekAlanYaz('p' + i, i + 1)));
sonuc.sekizParalel = { basarili: paralel.filter(x => x.ok).length, kayit: await oku() };

// 7) Temizlik
const del = await fetch(`${BASE}/publicData/${TOKEN}?key=${KEY}`, { method: 'DELETE', headers: admin });
console.log('test belgesi silindi:', del.status);
console.log(JSON.stringify(sonuc, null, 1));
