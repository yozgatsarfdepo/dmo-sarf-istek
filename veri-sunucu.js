// ============================================================
// DMO SARF İSTEK — KURUM İÇİ VERİ SUNUCUSU (bağımlılık yok)
// ============================================================
// Ne yapar?
//   1) public/ klasöründeki programı LAN'dan yayınlar (statik)
//   2) /api/* üzerinden dosya tabanlı veri deposunu okur/yazar
//   3) Admin için yerel oturum (şifre + imzalı çerez) sağlar
//   4) Server-Sent Events ile canlı güncelleme gönderir
//
// Kullanım:
//   node veri-sunucu.js                     → veri: ./veri, port 8080
//   node veri-sunucu.js 80                  → port 80
//   node veri-sunucu.js 8080 "D:\\DMO-veri"  → veri klasörünü elle seç
//   node veri-sunucu.js 8080 "\\\\SUNUCU\\Paylasim\\DMO-veri"   (ağ paylaşımı)
//
// İlk şifre: "admin" — giriş yaptıktan sonra Ayarlar'dan değiştirin.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Depo } = require('./veri-depo.js');

const SIFRE_MODU = process.argv[2] === '--sifre';

// ---------- ayar dosyası (dmo-ayarlar.txt) ----------
// Sunucu bilgisayarda ayarları her seferinde komut yazmadan değiştirmek için
// program klasöründeki dmo-ayarlar.txt okunur. Öncelik sırası:
//   komut satırı > ortam değişkeni > dmo-ayarlar.txt > varsayılan
// Böylece başlat.cmd çift tıklanınca doğru klasör ve port kullanılır.
function ayarOku() {
  const out = {};
  let metin = '';
  try {
    metin = fs.readFileSync(path.join(__dirname, 'dmo-ayarlar.txt'), 'utf8').replace(/^\uFEFF/, '');
  } catch (e) { return out; }
  for (const satir of metin.split(/\r?\n/)) {
    const s = satir.trim();
    if (!s || s.startsWith('#') || s.startsWith(';')) continue;
    const i = s.indexOf('=');
    if (i < 0) continue;
    out[s.slice(0, i).trim().toUpperCase()] = s.slice(i + 1).trim();
  }
  return out;
}
const AYAR = ayarOku();

const PORT = SIFRE_MODU
  ? 0
  : Number(process.argv[2] || process.env.PORT || AYAR.PORT || 8080);
// --sifre modunda 3. argüman şifredir; veri klasörü 4. sıraya kayar.
const VERI_KOK = SIFRE_MODU
  ? (process.argv[4] || process.env.DMO_VERI || AYAR.VERI_KLASORU || path.join(__dirname, 'veri'))
  : (process.argv[3] || process.env.DMO_VERI || AYAR.VERI_KLASORU || path.join(__dirname, 'veri'));
const KOK = path.join(__dirname, 'public');
const OTURUM_ADI = 'dmo_oturum';
const OTURUM_SURE_MS = 8 * 60 * 60 * 1000;   // 8 saat

// Bloklayan bekleme (açılışta ağ paylaşımı henüz hazır olmayabilir).
function bekle(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (e) { /* yoksay */ }
}

// Veri klasörünü hazırlar. Ağ paylaşımı (\\SUNUCU\...) yolu açılışta geç
// hazır olabileceği için birkaç kez denenir. Ulaşılamıyorsa sunucu BOŞ bir
// yerel klasörle açılmaz — yanlışlıkla "veriler kayboldu" görüntüsü vermemek
// için açık bir hatayla durur.
function veriKlasoruHazirla(kok) {
  const agYolu = /^\\\\/.test(kok);   // UNC: \\SUNUCU\Paylasim\...
  const deneme = agYolu ? 3 : 1;
  let sonHata = null;
  for (let i = 0; i < deneme; i++) {
    try {
      fs.mkdirSync(kok, { recursive: true });
      if (i > 0) console.log('  Veri klasörüne ulaşıldı: ' + kok);
      return { ok: true };
    } catch (e) {
      sonHata = e;
      if (i < deneme - 1) {
        console.log('  Veri klasörüne ulaşılamadı, tekrar deneniyor (' + (i + 1) + '/' + (deneme - 1) + '): ' + kok);
        bekle(3000);
      }
    }
  }
  return { ok: false, hata: sonHata };
}

const hazir = veriKlasoruHazirla(VERI_KOK);
if (!hazir.ok) {
  console.error(
    '\n  BAŞLATILAMADI: veri klasörüne ulaşılamıyor.\n' +
    '  Klasör : ' + VERI_KOK + '\n' +
    '  Sebep  : ' + (hazir.hata && hazir.hata.message ? hazir.hata.message : 'bilinmiyor') + '\n\n' +
    '  Kontrol listesi:\n' +
    '   1) Ağ paylaşımı erişilebilir mi?  (Gezgin\'de açmayı deneyin)\n' +
    '   2) Bu bilgisayar kurum ağında mı?\n' +
    '   3) Paylaşım için kullanıcı adı/şifre gerekiyor mu?\n' +
    '      → net use V: \\\\SUNUCU\\Paylasim /user:ALAN\\kullanici\n' +
    '   4) Yolu değiştirmek için dmo-ayarlar.txt içindeki VERI_KLASORU satırını düzenleyin.\n\n' +
    '  Yerel disk kullanmak için: VERI_KLASORU=C:\\DMO\\veri\n'
  );
  process.exit(1);
}

const depo = new Depo(VERI_KOK);

// ---------- komut satırından şifre değiştirme ----------
//   node veri-sunucu.js --sifre "yeniSifre"
// Sunucu kapalıyken çalıştırılmalı (kilit dosyası varsa uyarır).
if (SIFRE_MODU) {
  try {
    depo.ac();
    const yeni = String(process.argv[3] || '').trim();
    if (yeni.length < 6) {
      console.error('\n  Yeni şifre en az 6 karakter olmalı.\n  Örnek: node veri-sunucu.js --sifre "YeniSifre123"\n');
      process.exit(1);
    }
    depo.sifreDegistir(yeni);
    depo.kilitBirak();
    console.log('\n  Yönetici şifresi güncellendi. (veri klasörü: ' + VERI_KOK + ')\n');
    process.exit(0);
  } catch (e) {
    console.error('\n  HATA: ' + e.message + '\n');
    process.exit(1);
  }
}

// ---------- yardımcılar ----------
const TIP = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword'
};
const YONLENDIRME = { '/': 'index.html', '/admin': 'index.html', '/service': 'service.html', '/servis': 'service.html', '/genel': 'genel.html' };

function json(res, kod, govde, basliklar = {}) {
  const t = Buffer.from(JSON.stringify(govde), 'utf8');
  res.writeHead(kod, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': t.length, 'Cache-Control': 'no-store', ...basliklar
  });
  res.end(t);
}

function govdeOku(req, sinir = 60 * 1024 * 1024) {
  return new Promise((coz, red) => {
    const parcalar = []; let boyut = 0;
    req.on('data', c => {
      boyut += c.length;
      if (boyut > sinir) { red(new Error('Gönderilen veri çok büyük')); req.destroy(); return; }
      parcalar.push(c);
    });
    req.on('end', () => coz(Buffer.concat(parcalar)));
    req.on('error', red);
  });
}

async function jsonGovde(req) {
  const ham = await govdeOku(req);
  if (!ham.length) return {};
  try { return JSON.parse(ham.toString('utf8')); }
  catch (e) { throw new Error('Geçersiz JSON gövde'); }
}

function cerezler(req) {
  const ham = String(req.headers.cookie || '');
  const sonuc = {};
  for (const parca of ham.split(';')) {
    const i = parca.indexOf('=');
    if (i < 0) continue;
    sonuc[parca.slice(0, i).trim()] = decodeURIComponent(parca.slice(i + 1).trim());
  }
  return sonuc;
}

// ---------- oturum (imzalı çerez) ----------
function imzala(veri) {
  const g = depo.veri.ayarlar.oturumGizli;
  return crypto.createHmac('sha256', g).update(veri).digest('base64url');
}

function oturumOlustur() {
  const icerik = Buffer.from(JSON.stringify({ b: Date.now() }), 'utf8').toString('base64url');
  return icerik + '.' + imzala(icerik);
}

function oturumGecerli(req) {
  const c = cerezler(req)[OTURUM_ADI];
  if (!c) return false;
  const [icerik, imza] = String(c).split('.');
  if (!icerik || !imza) return false;
  const beklenen = imzala(icerik);
  if (imza.length !== beklenen.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(imza), Buffer.from(beklenen))) return false;
  try {
    const { b } = JSON.parse(Buffer.from(icerik, 'base64url').toString('utf8'));
    return Date.now() - Number(b) < OTURUM_SURE_MS;
  } catch (e) { return false; }
}

function oturumCerezi(deger, sil) {
  const parcalar = [`${OTURUM_ADI}=${deger || ''}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  parcalar.push(sil ? 'Max-Age=0' : `Max-Age=${Math.floor(OTURUM_SURE_MS / 1000)}`);
  return parcalar.join('; ');
}

// ---------- süre denetimi (portal yazma) ----------
function sureDurumu(s) {
  const simdi = Date.now();
  if (s.baslangic) {
    const t = new Date(s.baslangic).getTime();
    if (!isNaN(t) && simdi < t) return 'baslamadi';
  }
  if (s.bitis) {
    const t = new Date(s.bitis).getTime();
    if (!isNaN(t) && simdi > t) return 'doldu';
  }
  return '';
}

// ---------- canlı güncelleme (SSE) ----------
const dinleyiciler = new Set();

function yayinla(olay) {
  const satir = 'data: ' + JSON.stringify(olay) + '\n\n';
  for (const res of dinleyiciler) {
    try { res.write(satir); } catch (e) { dinleyiciler.delete(res); }
  }
}

function gunluk(tip, islem, hedef, detay) {
  depo.gunlukEkle({
    zaman: new Date().toISOString(),
    kullanici: 'admin',
    tip, islem, hedef, detay: String(detay || '')
  });
}

// ---------- portal görünümü ----------
function portalVerisi(token) {
  const s = depo.servis(token);
  if (!s) return null;
  const uyeler = {};
  for (const id of s.listeler || []) {
    const d = depo.donem(id);
    if (!d) continue;
    const m = depo.malzemeAl(id);
    uyeler[id] = {
      serviceId: s.token, ad: d.ad || '', aySure: Number(d.aySure) || 0,
      branslar: m.branslar || [], malzemeUpdatedAt: m.updatedAt || ''
    };
  }
  const ilk = Object.keys(uyeler)[0] || '';
  const ilkM = ilk ? depo.malzemeAl(ilk) : { branslar: [] };
  return {
    token: s.token, name: s.name, tip: s.tip || '', kisi: s.kisi || null,
    genelKod: s.genelKod || '',
    istekBaslangic: s.baslangic || '', istekBitis: s.bitis || '',
    donemId: ilk, donemAd: ilk ? (uyeler[ilk].ad || '') : '',
    aySure: ilk ? uyeler[ilk].aySure : 0,
    branslar: ilkM.branslar || [],
    malzemeUpdatedAt: ilkM.updatedAt || '',
    uyeler,
    istekler: depo.istekToken(token)
  };
}

// ---------- API ----------
async function api(req, res, url) {
  const yol = url.pathname.replace(/^\/api/, '');
  const yontem = req.method;
  const girisli = oturumGecerli(req);
  const admin = () => { if (!girisli) { json(res, 401, { hata: 'Yönetici girişi gerekli' }); return false; } return true; };

  // --- mod algılama ---
  if (yol === '/saglik' && yontem === 'GET') {
    return json(res, 200, {
      ok: true, mod: 'dosya', surum: depo.veri.ayarlar.surum || '3.0', zaman: new Date().toISOString(),
      // Servislere verilecek bağlantılar bu adreslerden biriyle kurulmalı.
      adresler: yerelAdresler().map(y => y.ip),
      port: PORT
    });
  }

  // --- oturum ---
  if (yol === '/giris' && yontem === 'POST') {
    const { sifre } = await jsonGovde(req);
    if (!depo.sifreDogru(String(sifre || ''))) {
      await new Promise(r => setTimeout(r, 350));   // kaba kuvvet yavaşlatma
      return json(res, 401, { hata: 'Şifre hatalı' });
    }
    return json(res, 200, { ok: true, ilkSifre: !!depo.veri.ayarlar.ilkSifre },
      { 'Set-Cookie': oturumCerezi(oturumOlustur(), false) });
  }

  if (yol === '/cikis' && yontem === 'POST') {
    return json(res, 200, { ok: true }, { 'Set-Cookie': oturumCerezi('', true) });
  }

  if (yol === '/sifre' && yontem === 'POST') {
    if (!admin()) return;
    const { eski, yeni } = await jsonGovde(req);
    if (!depo.sifreDogru(String(eski || ''))) return json(res, 401, { hata: 'Mevcut şifre hatalı' });
    if (String(yeni || '').length < 6) return json(res, 400, { hata: 'Yeni şifre en az 6 karakter olmalı' });
    depo.sifreDegistir(String(yeni));
    gunluk('Ayarlar', 'Şifre değiştirildi', 'admin', '');
    return json(res, 200, { ok: true });
  }

  // --- durum ---
  if (yol === '/durum' && yontem === 'GET') {
    return json(res, 200, {
      girisli, surum: depo.veri.ayarlar.surum || '3.0', ilkSifre: !!depo.veri.ayarlar.ilkSifre,
      donemler: depo.donemler()
    });
  }

  // --- canlı olaylar ---
  if (yol === '/olaylar' && yontem === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no'
    });
    res.write('retry: 5000\n\n');
    dinleyiciler.add(res);
    const kalp = setInterval(() => { try { res.write(': kalp\n\n'); } catch (e) { /* yoksay */ } }, 25000);
    req.on('close', () => { clearInterval(kalp); dinleyiciler.delete(res); });
    return;
  }

  // --- şartname indirme (herkese açık: portal 📄 düğmesi) ---
  const sartIndir = yol.match(/^\/sartname\/([^/]+)$/);
  if (sartIndir && yontem === 'GET') {
    const kod = decodeURIComponent(sartIndir[1]);
    const s = depo.sartDosya(kod);
    if (!s) return json(res, 404, { hata: 'Şartname bulunamadı' });
    const tip = s.kayit.contentType || TIP[path.extname(s.tam).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': tip,
      'Content-Length': fs.statSync(s.tam).size,
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(s.kayit.fileName || kod)}`,
      'Cache-Control': 'private, max-age=300'
    });
    return fs.createReadStream(s.tam).pipe(res);
  }

  // --- portal (servis) ---
  const portal = yol.match(/^\/portal\/([^/]+)(\/.*)?$/);
  if (portal) {
    const token = decodeURIComponent(portal[1]);
    const alt = portal[2] || '';
    const s = depo.servis(token);
    if (!s) return json(res, 404, { hata: 'Bu link geçersiz veya kaldırılmış' });

    if (!alt && yontem === 'GET') return json(res, 200, portalVerisi(token));

    if (alt === '/istek' && yontem === 'POST') {
      const b = await jsonGovde(req);
      const donemId = String(b.donemId || '');
      const anahtar = String(b.materialKey || '');
      if (!donemId || !anahtar) return json(res, 400, { hata: 'Eksik bilgi' });
      if (!(s.listeler || []).includes(donemId)) return json(res, 403, { hata: 'Bu liste linke bağlı değil' });

      const yoneticiMi = girisli && b.yonetici === true;
      if (!yoneticiMi) {
        const durum = sureDurumu(s);
        if (durum === 'baslamadi') return json(res, 403, { hata: 'Talep dönemi henüz başlamadı' });
        if (durum === 'doldu') return json(res, 403, { hata: 'Talep süresi doldu' });
      }

      let kayit = null;
      if (b.miktar === null || b.miktar === undefined || Number(b.miktar) <= 0) {
        await depo.istekYaz(token, donemId, anahtar, null);
      } else {
        kayit = { miktar: Number(b.miktar), tarih: new Date().toISOString() };
        if (yoneticiMi) {
          kayit.y = true;
          const e = Number(b.eski);
          if (Number.isFinite(e) && e >= 0) kayit.e = e;
        }
        await depo.istekYaz(token, donemId, anahtar, kayit);
        if (yoneticiMi) {
          gunluk('Miktar', 'Yönetici belirledi', s.name, `${anahtar} · ${b.eski ?? 0} → ${b.miktar}`);
        }
      }
      yayinla({ tip: 'istek', token, donemId, materialKey: anahtar });
      return json(res, 200, { ok: true, tarih: kayit ? kayit.tarih : '', y: !!(kayit && kayit.y) });
    }
    return json(res, 404, { hata: 'Bilinmeyen istek' });
  }

  // --- genel link portalı (kimliksiz) ---
  const genelYolu = yol.match(/^\/genel\/([^/]+)(\/.*)?$/);
  if (genelYolu) {
    const kod = decodeURIComponent(genelYolu[1]);
    const alt = genelYolu[2] || '';
    const link = depo.veri.genelLinkler[kod];
    if (!link) return json(res, 404, { hata: 'Bu bağlantı geçersiz veya kaldırılmış' });
    if (link.aktif === false) return json(res, 403, { hata: 'Bu bağlantı kapatılmış' });

    const durum = sureDurumu({ baslangic: link.baslangic, bitis: link.bitis });

    // Firestore davranışıyla aynı: linki bilen, kişi listesini ve PIN'i görür.
    // (Bu link zaten kişisel linklere açılan kapıdır; kurum içinde paylaşılır.)
    if (!alt && yontem === 'GET') {
      return json(res, 200, { link: { ...link, durum } });
    }

    if (alt === '/basvuru' && yontem === 'POST') {
      if (durum === 'doldu') return json(res, 403, { hata: 'Başvuru süresi doldu' });
      if (durum === 'baslamadi') return json(res, 403, { hata: 'Başvurular henüz başlamadı' });
      const b = await jsonGovde(req);
      const ad = String(b.ad || '').trim();
      if (ad.length < 3) return json(res, 400, { hata: 'Ad soyad en az 3 karakter olmalı' });
      if (ad.length > 80) return json(res, 400, { hata: 'Ad soyad çok uzun' });

      const kayit = {
        id: 'talep-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex'),
        kod, ad,
        unvan: String(b.unvan || '').trim(),
        tip: b.tip === 'dr' ? 'dr' : 'diger',
        brans: String(b.brans || '').trim(),
        birim: String(b.birim || link.birim || '').trim(),
        durum: 'bekliyor',
        createdAt: new Date().toISOString()
      };
      depo.veri.kayitTalepleri.push(kayit);
      await depo.yaz('kayit-talepleri.json', depo.veri.kayitTalepleri);
      gunluk('Genel link', 'Başvuru alındı', kayit.ad, `${kod} · ${kayit.brans || '—'}`);
      yayinla({ tip: 'basvuru', kod });
      return json(res, 200, { talep: kayit, onayGerekli: link.onayGerekli !== false });
    }

    return json(res, 404, { hata: 'Bilinmeyen istek' });
  }

  // ================= BUNDAN SONRASI YÖNETİCİ =================
  if (!admin()) return;

  // --- dönemler ---
  if (yol === '/donemler' && yontem === 'GET') {
    return json(res, 200, { donemler: depo.donemler(), stok: depo.veri.stok });
  }

  if (yol === '/donem' && yontem === 'POST') {
    const b = await jsonGovde(req);
    if (!String(b.ad || '').trim()) return json(res, 400, { hata: 'Dönem adı boş olamaz' });
    const d = depo.donemEkle(b.ad, { aySure: b.aySure });
    gunluk('Dönem', 'Oluşturuldu', d.ad, d.id);
    yayinla({ tip: 'donem', id: d.id });
    return json(res, 200, { donem: d });
  }

  const donemYolu = yol.match(/^\/donem\/([^/]+)(\/.*)?$/);
  if (donemYolu) {
    const id = decodeURIComponent(donemYolu[1]);
    const alt = donemYolu[2] || '';
    const d = depo.donem(id);
    if (!d) return json(res, 404, { hata: 'Dönem bulunamadı' });

    if (!alt && yontem === 'GET') return json(res, 200, { donem: d });

    if (!alt && yontem === 'PATCH') {
      const b = await jsonGovde(req);
      const y = depo.donemGuncelle(id, b);
      gunluk('Dönem', 'Güncellendi', y.ad, JSON.stringify(b));
      // Süre değiştiyse servis linklerine yay
      if (b.aySure !== undefined) {
        for (const s of depo.servisler()) if ((s.listeler || []).includes(id)) s.aySure = Number(b.aySure) || 0;
        depo.yaz('servisler.json', depo.veri.servisler);
      }
      yayinla({ tip: 'donem', id });
      return json(res, 200, { donem: y });
    }

    if (!alt && yontem === 'DELETE') {
      depo.donemSil(id);
      gunluk('Dönem', 'Silindi', d.ad, id);
      yayinla({ tip: 'donem', id });
      return json(res, 200, { ok: true });
    }

    if (alt === '/malzemeler' && yontem === 'GET') {
      const m = depo.malzemeAl(id);
      return json(res, 200, { updatedAt: m.updatedAt, branslar: m.branslar, malzemeler: m.liste });
    }

    if (alt === '/malzemeler' && yontem === 'POST') {
      const b = await jsonGovde(req);
      const liste = Array.isArray(b.malzemeler) ? b.malzemeler : [];
      const branslar = Array.isArray(b.branslar) ? b.branslar : [];
      const v = await depo.malzemeYaz(id, liste, branslar, b.dosya);
      gunluk('Excel', 'Yüklendi', (b.dosya ? b.dosya + ' · ' : '') + d.ad, `${liste.length} malzeme`);
      yayinla({ tip: 'malzeme', donemId: id, updatedAt: v.updatedAt });
      return json(res, 200, { updatedAt: v.updatedAt, adet: liste.length });
    }

    if (alt === '/servisler' && yontem === 'GET') {
      return json(res, 200, { servisler: depo.servisler().filter(s => (s.listeler || []).includes(id)) });
    }

    if (alt === '/servisler' && yontem === 'POST') {
      const b = await jsonGovde(req);
      const ad = String(b.ad || '').trim();
      if (!ad) return json(res, 400, { hata: 'Servis adı boş olamaz' });
      const listeler = (Array.isArray(b.listeler) && b.listeler.length ? b.listeler : [id]).map(String);
      if (!listeler.includes(id)) listeler.unshift(id);
      const s = depo.servisEkle(ad, listeler, {
        baslangic: b.baslangic, bitis: b.bitis,
        tip: b.tip || '', kisi: b.kisi || null, genelKod: b.genelKod || ''
      });
      gunluk('Servis', 'Eklendi', ad, `${listeler.length} liste · ${s.token}`);
      yayinla({ tip: 'servis', token: s.token });
      return json(res, 200, { servis: s });
    }
  }

  // --- servis işlemleri ---
  const servisYolu = yol.match(/^\/servis\/([^/]+)$/);
  if (servisYolu) {
    const token = decodeURIComponent(servisYolu[1]);
    const s = depo.servis(token);
    if (!s) return json(res, 404, { hata: 'Servis bulunamadı' });

    if (yontem === 'GET') return json(res, 200, { servis: s });

    if (yontem === 'PATCH') {
      const b = await jsonGovde(req);
      const y = depo.servisGuncelle(token, b);
      gunluk('Servis', 'Güncellendi', y.name, Object.keys(b).join(', '));
      yayinla({ tip: 'servis', token });
      return json(res, 200, { servis: y });
    }
    if (yontem === 'DELETE') {
      depo.servisSil(token);
      gunluk('Servis', 'Silindi', s.name, token);
      yayinla({ tip: 'servis', token });
      return json(res, 200, { ok: true });
    }
  }

  // --- dönem istekleri (matris) ---
  const istekYolu = yol.match(/^\/donem\/([^/]+)\/istekler$/);
  if (istekYolu && yontem === 'GET') {
    const id = decodeURIComponent(istekYolu[1]);
    const requests = {}, requestInfo = {};
    for (const s of depo.servisler()) {
      if (!(s.listeler || []).includes(id)) continue;
      const dilim = (depo.istekToken(s.token))[id] || {};
      for (const [key, rec] of Object.entries(dilim)) {
        const m = Number(rec && rec.miktar) || 0;
        if (!m) continue;
        if (!requests[key]) requests[key] = {};
        requests[key][s.token] = m;
        if (!requestInfo[key]) requestInfo[key] = {};
        requestInfo[key][s.token] = {
          miktar: m, tarih: rec.tarih || '',
          y: rec.y === true, e: rec.e === undefined ? null : Number(rec.e)
        };
      }
    }
    return json(res, 200, { requests, requestInfo });
  }

  // --- genel linkler ---
  if (yol === '/genel-linkler' && yontem === 'GET') {
    return json(res, 200, { linkler: Object.values(depo.veri.genelLinkler) });
  }
  if (yol === '/genel-linkler' && yontem === 'POST') {
    const b = await jsonGovde(req);
    if (!String(b.ad || '').trim()) return json(res, 400, { hata: 'Link adı boş olamaz' });
    const donemler = (b.donemler || []).map(String).filter(Boolean);
    if (!donemler.length) return json(res, 400, { hata: 'En az bir liste seçin' });
    const pin = String(b.pin || '').trim();
    if (pin && !/^\d{4,6}$/.test(pin)) return json(res, 400, { hata: 'PIN 4-6 haneli sayı olmalı' });
    const baslangic = String(b.baslangic || '').trim();
    const bitis = String(b.bitis || '').trim();
    if (baslangic && bitis && new Date(bitis) <= new Date(baslangic)) {
      return json(res, 400, { hata: 'Bitiş zamanı başlangıçtan sonra olmalı' });
    }
    // Branş listesi seçilen listelerin birleşimidir (form açılır listesi).
    const branslar = Array.from(new Set(
      donemler.flatMap(id => (depo.donem(id)?.branslar) || [])
    )).sort((a, c) => String(a).localeCompare(String(c), 'tr'));
    const kod = crypto.randomBytes(10).toString('hex');
    const link = {
      kod, ad: String(b.ad).trim(), birim: String(b.birim || '').trim(),
      onayGerekli: b.onayGerekli !== false,
      baslangic, bitis, pin, donemler, branslar,
      aktif: true, kisiler: {}, createdAt: new Date().toISOString()
    };
    depo.veri.genelLinkler[kod] = link;
    await depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
    gunluk('Genel link', 'Oluşturuldu', link.ad, kod);
    return json(res, 200, { link });
  }

  const glYolu = yol.match(/^\/genel-linkler\/([^/]+)$/);
  if (glYolu) {
    const kod = decodeURIComponent(glYolu[1]);
    const link = depo.veri.genelLinkler[kod];
    if (!link) return json(res, 404, { hata: 'Link bulunamadı' });
    if (yontem === 'GET') return json(res, 200, { link });
    if (yontem === 'PATCH') {
      const b = await jsonGovde(req);
      for (const k of ['ad', 'birim', 'baslangic', 'bitis', 'pin']) if (b[k] !== undefined) link[k] = String(b[k] || '');
      if (b.aktif !== undefined) link.aktif = !!b.aktif;
      if (b.donemler !== undefined) link.donemler = (b.donemler || []).map(String);
      depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
      // Kişilerin servis kayıtlarına süreyi yay
      if (b.baslangic !== undefined || b.bitis !== undefined) {
        for (const sid of Object.keys(link.kisiler || {})) {
          const k = link.kisiler[sid];
          if (k && k.token) depo.servisGuncelle(k.token, { baslangic: link.baslangic, bitis: link.bitis });
        }
      }
      gunluk('Genel link', 'Güncellendi', link.ad, Object.keys(b).join(', '));
      return json(res, 200, { link });
    }
    if (yontem === 'DELETE') {
      delete depo.veri.genelLinkler[kod];
      depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
      gunluk('Genel link', 'Silindi', link.ad, kod);
      return json(res, 200, { ok: true });
    }
  }

  // --- kişiler (genel link altında) ---
  const kisiYolu = yol.match(/^\/genel-linkler\/([^/]+)\/kisiler$/);
  if (kisiYolu && yontem === 'POST') {
    const kod = decodeURIComponent(kisiYolu[1]);
    const link = depo.veri.genelLinkler[kod];
    if (!link) return json(res, 404, { hata: 'Link bulunamadı' });
    const b = await jsonGovde(req);
    const satirlar = Array.isArray(b.satirlar) ? b.satirlar : [];
    const eklenen = [];
    const atlanan = [];
    for (const satir of satirlar) {
      const ad = String(satir.ad || '').trim();
      if (!ad) { atlanan.push({ ad: '', neden: 'ad boş' }); continue; }
      const unvan = String(satir.unvan || '').trim();
      const brans = String(satir.brans || '').trim();
      const tamAd = unvan && !ad.toLowerCase().startsWith(unvan.toLowerCase()) ? `${unvan} ${ad}` : ad;
      const varMi = Object.values(link.kisiler || {}).some(k =>
        String(k.ad || '').toLowerCase() === tamAd.toLowerCase() && String(k.brans || '') === brans);
      if (varMi) { atlanan.push({ ad: tamAd, neden: 'zaten var' }); continue; }
      const s = depo.servisEkle(tamAd, link.donemler, {
        tip: 'kisi', kisi: { unvan, brans, birim: String(satir.birim || link.birim || '').trim(), tip: satir.tip === 'dr' ? 'dr' : 'diger' },
        genelKod: kod, baslangic: link.baslangic, bitis: link.bitis
      });
      link.kisiler[s.token] = { ...s.kisi, ad: tamAd, token: s.token, aktif: true, createdAt: s.createdAt };
      eklenen.push(tamAd);
    }
    depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
    gunluk('Genel link', 'Kişi eklendi', link.ad, `${eklenen.length} kişi`);
    yayinla({ tip: 'kisi', kod });
    return json(res, 200, { eklenen: eklenen.length, atlanan });
  }

  const kisiTek = yol.match(/^\/genel-linkler\/([^/]+)\/kisiler\/([^/]+)$/);
  if (kisiTek) {
    const kod = decodeURIComponent(kisiTek[1]);
    const sid = decodeURIComponent(kisiTek[2]);
    const link = depo.veri.genelLinkler[kod];
    if (!link || !link.kisiler?.[sid]) return json(res, 404, { hata: 'Kişi bulunamadı' });
    if (yontem === 'PATCH') {
      const b = await jsonGovde(req);
      const k = link.kisiler[sid];
      if (b.aktif !== undefined) k.aktif = !!b.aktif;
      for (const x of ['unvan', 'brans', 'birim', 'ad']) if (b[x] !== undefined) k[x] = String(b[x] || '').trim();
      await depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
      if (k.token) {
        const yama = { kisi: { unvan: k.unvan, brans: k.brans, birim: k.birim } };
        if (b.aktif !== undefined) yama.aktif = !!b.aktif;
        if (b.ad !== undefined || b.unvan !== undefined) yama.name = k.ad;
        depo.servisGuncelle(k.token, yama);
        depo.sayacGuncelle(depo.servis(k.token)?.listeler || []);
      }
      gunluk('Genel link', b.aktif !== undefined ? (b.aktif ? 'Kişi etkinleştirildi' : 'Kişi pasifleştirildi') : 'Kişi düzenlendi',
        k.ad, `${k.brans || ''} · ${k.birim || ''}`);
      return json(res, 200, { kisi: k });
    }
    if (yontem === 'DELETE') {
      const k = link.kisiler[sid];
      if (k.token) depo.servisSil(k.token);
      delete link.kisiler[sid];
      depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
      gunluk('Genel link', 'Kişi silindi', k.ad, '');
      return json(res, 200, { ok: true });
    }
  }

  // --- kayıt talepleri ---
  if (yol === '/kayit-talepleri' && yontem === 'GET') {
    return json(res, 200, { talepler: depo.veri.kayitTalepleri });
  }
  const talepYolu = yol.match(/^\/kayit-talepleri\/([^/]+)(\/.*)?$/);
  if (talepYolu) {
    const tid = decodeURIComponent(talepYolu[1]);
    const alt = talepYolu[2] || '';
    const i = depo.veri.kayitTalepleri.findIndex(t => t.id === tid);
    if (i < 0) return json(res, 404, { hata: 'Talep bulunamadı' });
    const talep = depo.veri.kayitTalepleri[i];

    if (alt === '/onay' && yontem === 'POST') {
      const link = depo.veri.genelLinkler[talep.kod];
      if (!link) return json(res, 404, { hata: 'Link bulunamadı' });
      const tamAd = talep.unvan ? `${talep.unvan} ${talep.ad}` : talep.ad;
      const s = depo.servisEkle(tamAd, link.donemler, {
        tip: 'kisi', kisi: { unvan: talep.unvan, brans: talep.brans, birim: talep.birim, tip: talep.tip === 'dr' ? 'dr' : 'diger' },
        genelKod: talep.kod, baslangic: link.baslangic, bitis: link.bitis
      });
      link.kisiler[s.token] = { ...s.kisi, ad: tamAd, token: s.token, aktif: true, createdAt: s.createdAt };
      depo.veri.kayitTalepleri.splice(i, 1);
      await depo.yaz('genel-linkler.json', depo.veri.genelLinkler);
      await depo.yaz('kayit-talepleri.json', depo.veri.kayitTalepleri);
      gunluk('Genel link', 'Başvuru onaylandı', tamAd, `${talep.kod} · ${talep.brans || '—'}`);
      yayinla({ tip: 'kisi', kod: talep.kod });
      return json(res, 200, { kisi: link.kisiler[s.token] });
    }
    if (yontem === 'DELETE') {
      depo.veri.kayitTalepleri.splice(i, 1);
      await depo.yaz('kayit-talepleri.json', depo.veri.kayitTalepleri);
      gunluk('Genel link', 'Başvuru reddedildi', talep.ad, talep.kod);
      return json(res, 200, { ok: true });
    }
  }

  // --- günlük ---
  if (yol === '/gunluk' && yontem === 'GET') {
    const adet = Math.min(1000, Number(url.searchParams.get('adet')) || 300);
    return json(res, 200, { kayitlar: depo.gunlukOku(adet) });
  }

  // --- şartnameler ---
  if (yol === '/sartnameler' && yontem === 'GET') {
    return json(res, 200, { liste: Object.values(depo.sartIndeks()) });
  }
  if (yol === '/sartnameler' && yontem === 'POST') {
    const kod = String(req.headers['x-smt-kodu'] || '').trim();
    if (!kod) return json(res, 400, { hata: 'SMT kodu eksik' });
    const ad = decodeURIComponent(String(req.headers['x-dosya-adi'] || kod));
    const tip = String(req.headers['content-type'] || 'application/octet-stream');
    const tampon = await govdeOku(req);
    if (!tampon.length) return json(res, 400, { hata: 'Dosya boş' });
    const kayit = depo.sartEkle({
      smtKodu: kod, fileName: ad, size: tampon.length, contentType: tip,
      lastModified: Number(req.headers['x-degisti'] || 0) || Date.now(),
      updatedAt: new Date().toISOString()
    }, tampon);
    gunluk('Şartname', 'Yüklendi', kod, `${ad} · ${(tampon.length / 1024).toFixed(0)} KB`);
    yayinla({ tip: 'sartname', kod });
    return json(res, 200, { kayit });
  }
  const sartSil = yol.match(/^\/sartnameler\/([^/]+)$/);
  if (sartSil && yontem === 'GET') {
    const kod = decodeURIComponent(sartSil[1]);
    const kayit = Object.values(depo.sartIndeks()).find(x => String(x && x.smtKodu) === kod);
    return kayit ? json(res, 200, { kayit }) : json(res, 404, { hata: 'Şartname bulunamadı' });
  }
  if (sartSil && yontem === 'DELETE') {
    const kod = decodeURIComponent(sartSil[1]);
    depo.sartSil(kod);
    gunluk('Şartname', 'Silindi', kod, '');
    yayinla({ tip: 'sartname', kod });
    return json(res, 200, { ok: true });
  }

  // --- stok hafızası (İD eşleştirme) ---
  if (yol === '/stok' && yontem === 'GET') return json(res, 200, { stok: depo.veri.stok });
  if (yol === '/stok' && yontem === 'PUT') {
    const b = await jsonGovde(req);
    depo.veri.stok = b.stok || {};
    depo.yaz('stok.json', depo.veri.stok);
    return json(res, 200, { ok: true });
  }

  // ================= AKTARIM (Firestore → dosya) =================
  // İstemci (tarayıcı) Firestore'dan okur, buraya adım adım gönderir.
  // Her adım ayrı istek: 591 şartname dosyası tek istekte gönderilmez.
  if (yol === '/goc/durum' && yontem === 'GET') {
    return json(res, 200, { hedef: depo.gocDurum(), veriKlasoru: VERI_KOK });
  }

  if (yol === '/goc/donem' && yontem === 'POST') {
    const b = await jsonGovde(req);
    if (!b.id || !b.ad) return json(res, 400, { hata: 'Dönem kimliği ve adı gerekli' });
    const sonuc = await depo.gocDonemYaz({
      id: b.id, ad: b.ad, aySure: b.aySure, branslar: b.branslar || [],
      file: b.file || '', createdAt: b.createdAt || ''
    }, Array.isArray(b.malzemeler) ? b.malzemeler : []);
    return json(res, 200, { ok: true, donemId: sonuc.donem.id, adet: sonuc.adet });
  }

  if (yol === '/goc/servisler' && yontem === 'POST') {
    const b = await jsonGovde(req);
    const liste = Array.isArray(b.servisler) ? b.servisler : [];
    let eklenen = 0;
    for (const s of liste) {
      if (!s || !s.token) continue;
      if (depo.servis(s.token)) continue;
      depo.servisEkle(s.name || s.ad || 'Servis', s.listeler, {
        token: s.token, baslangic: s.baslangic, bitis: s.bitis,
        tip: s.tip, kisi: s.kisi, genelKod: s.genelKod, aktif: s.aktif,
        createdAt: s.createdAt
      });
      eklenen++;
    }
    return json(res, 200, { ok: true, eklenen, atlanan: liste.length - eklenen });
  }

  if (yol === '/goc/istekler' && yontem === 'POST') {
    const b = await jsonGovde(req);
    if (!b.token) return json(res, 400, { hata: 'Servis kimliği gerekli' });
    if (!depo.servis(b.token)) return json(res, 404, { hata: 'Servis bulunamadı: ' + b.token });
    await depo.istekTopluYaz(b.token, b.dilimler || {});
    const dilim = depo.istekToken(b.token);
    const adet = Object.values(dilim).reduce((a, d) => a + Object.keys(d).length, 0);
    return json(res, 200, { ok: true, adet });
  }

  if (yol === '/goc/genel-linkler' && yontem === 'POST') {
    const b = await jsonGovde(req);
    const linkler = Array.isArray(b.linkler) ? b.linkler : [];
    const talepler = Array.isArray(b.talepler) ? b.talepler : [];
    await depo.gocGenelLinklerYaz(linkler, talepler);
    return json(res, 200, { ok: true, linkler: linkler.length, talepler: talepler.length });
  }

  if (yol === '/goc/sartname' && yontem === 'POST') {
    const kod = String(req.headers['x-smt-kodu'] || '').trim();
    if (!kod) return json(res, 400, { hata: 'SMT kodu eksik' });
    const ad = decodeURIComponent(String(req.headers['x-dosya-adi'] || kod));
    const tip = String(req.headers['content-type'] || 'application/octet-stream');
    const tampon = await govdeOku(req);
    if (!tampon.length) return json(res, 400, { hata: 'Dosya boş' });
    const kayit = depo.sartEkle({
      smtKodu: kod, fileName: ad, size: tampon.length, contentType: tip,
      lastModified: Number(req.headers['x-degisti'] || 0) || Date.now(),
      updatedAt: new Date().toISOString()
    }, tampon);
    return json(res, 200, { ok: true, boyut: kayit.size });
  }

  if (yol === '/goc/stok' && yontem === 'POST') {
    const b = await jsonGovde(req);
    await depo.gocStokYaz(b.stok || {});
    return json(res, 200, { ok: true });
  }

  if (yol === '/goc/bitti' && yontem === 'POST') {
    const b = await jsonGovde(req);
    depo.gocSayaclariYenile();
    await depo.kuyruguBekle();
    gunluk('Aktarım', 'Firestore verisi aktarıldı', 'dosya modu',
      `${b.donemler || 0} dönem · ${b.malzemeler || 0} malzeme · ${b.servisler || 0} servis · ` +
      `${b.istekler || 0} talep satırı · ${b.sartnameler || 0} şartname`);
    yayinla({ tip: 'goc' });
    return json(res, 200, { ok: true, hedef: depo.gocDurum() });
  }

  // --- yedek ---
  if (yol === '/yedek' && yontem === 'GET') {    const zip = await depo.yedekZip();
    const ad = `dmo-yedek-${new Date().toISOString().slice(0, 10)}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip', 'Content-Length': zip.length,
      'Content-Disposition': `attachment; filename="${ad}"`, 'Cache-Control': 'no-store'
    });
    return res.end(zip);
  }

  return json(res, 404, { hata: 'Bilinmeyen API yolu: ' + yol });
}

// ---------- statik dosya sunumu ----------
function guvenliYol(istek) {
  let yol;
  try { yol = decodeURIComponent(istek.split('?')[0].split('#')[0]); } catch (e) { return null; }
  if (YONLENDIRME[yol]) return path.join(KOK, YONLENDIRME[yol]);
  if (/^\/s\/[A-Za-z0-9_-]{6,}\/?$/.test(yol)) return path.join(KOK, 'service.html');
  const hedef = path.normalize(path.join(KOK, yol));
  if (!hedef.startsWith(KOK)) return null;
  return hedef;
}

function yok(res) {
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end('<!doctype html><meta charset="utf-8"><h3>Sayfa bulunamadı</h3><p><a href="/">Ana sayfa</a></p>');
}

function statikSun(dosya, res) {
  fs.stat(dosya, (err, st) => {
    if (err || !st.isFile()) return yok(res);
    const ext = path.extname(dosya).toLowerCase();
    const onbellek = dosya.includes(path.sep + 'vendor' + path.sep) ? 'public, max-age=2592000' : 'no-cache';
    res.writeHead(200, {
      'Content-Type': TIP[ext] || 'application/octet-stream',
      'Cache-Control': onbellek, 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(dosya).pipe(res);
  });
}

function statik(req, res) {
  const hedef = guvenliYol(req.url || '/');
  if (!hedef) { res.writeHead(400); return res.end('Geçersiz adres'); }
  fs.stat(hedef, (err, st) => {
    if (err && !path.extname(hedef)) return statikSun(hedef + '.html', res);
    if (err) return yok(res);
    if (st.isDirectory()) return statikSun(path.join(hedef, 'index.html'), res);
    statikSun(hedef, res);
  });
}

// ---------- sunucu ----------
const sunucu = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://' + (req.headers.host || 'localhost'));

  if (url.pathname.startsWith('/api/')) {
    api(req, res, url).catch(e => {
      console.error('API hatası:', url.pathname, e && e.message);
      if (!res.headersSent) json(res, 500, { hata: e && e.message ? e.message : 'Sunucu hatası' });
    });
    return;
  }
  statik(req, res);
});

// Ağ arayüzleri. 169.254.x (APIPA) adresler gerçek bağlantı olmadığı için
// sona atılır; 192.168.x / 10.x kurum ağında en sık görülen aralıklardır.
function yerelAdresler() {
  const list = [];
  for (const [ad, arayuzler] of Object.entries(os.networkInterfaces())) {
    for (const a of arayuzler || []) if (a.family === 'IPv4' && !a.internal) list.push({ ad, ip: a.address });
  }
  const puan = ip => {
    if (/^192\.168\./.test(ip)) return 0;
    if (/^10\./.test(ip)) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    if (/^169\.254\./.test(ip)) return 9;
    return 3;
  };
  return list.sort((a, b) => puan(a.ip) - puan(b.ip));
}

try {
  depo.ac();
} catch (e) {
  const mesaj = String((e && e.message) || e);
  // Klasör başka bir sunucu tarafından kullanılıyorsa: çoğu zaman kullanıcı
  // programı iki kez başlatmıştır. Korkutucu değil, ne yapacağını söyle.
  if (/başka bir sunucu tarafından kullanılıyor/i.test(mesaj)) {
    const adresler = yerelAdresler().slice(0, 4).map(a => 'http://' + a.ip + ':' + PORT + '/');
    console.error(
      '\n  SUNUCU ZATEN ÇALIŞIYOR\n\n' + mesaj + '\n\n' +
      '  Yapılacak bir şey yok: program zaten açık.\n' +
      '  Tarayıcıdan kullanmaya devam edebilirsiniz:\n' +
      ['    http://localhost:' + PORT + '/', ...adresler.map(a => '    ' + a)].join('\n') + '\n\n' +
      '  Gerçekten yeniden başlatmak istiyorsanız önce açık sunucu penceresini kapatın.\n'
    );
    process.exit(1);
  }
  console.error('\n  BAŞLATILAMADI\n  ' + mesaj + '\n');
  process.exit(1);
}

sunucu.listen(PORT, '0.0.0.0', () => {
  const satirlar = [
    '',
    '  DMO Sarf İstek — kurum içi VERİ sunucusu hazır',
    '  ------------------------------------------------------',
    `  Bu bilgisayar : http://localhost:${PORT}/`
  ];
  for (const y of yerelAdresler()) satirlar.push(`  Ağdaki adres  : http://${y.ip}:${PORT}/   (${y.ad})`);
  satirlar.push(
    '  ------------------------------------------------------',
    `  Veri klasörü  : ${VERI_KOK}`,
    `  Program       : ${KOK}`,
    depo.veri.ayarlar.ilkSifre ? '  İlk şifre     : admin   (girişten sonra değiştirin!)' : '  Şifre         : (daha önce değiştirildi)',
    `  Dönem         : ${depo.donemler().length} · Servis: ${depo.servisler().length} · Şartname: ${Object.keys(depo.sartIndeks()).length}`,
    '  Durdurmak için: Ctrl+C',
    ''
  );
  console.log(satirlar.join('\n'));
});

sunucu.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error(
    `\n  BAŞLATILAMADI: ${PORT} portu başka bir program tarafından kullanılıyor.\n\n` +
    `  Çözüm 1: dmo-ayarlar.txt içindeki PORT değerini değiştirin (ör. PORT=8081)\n` +
    `  Çözüm 2: komut satırından başlatın → node veri-sunucu.js 8081\n\n` +
    `  Hangi programın kullandığını görmek için:\n` +
    `    netstat -ano | findstr :${PORT}\n`);
  else console.error('\n  Sunucu hatası:', e.message, '\n');
  process.exit(1);
});

function kapat() {
  console.log('\n  Kapatılıyor...');
  depo.kilitBirak();
  process.exit(0);
}
process.on('SIGINT', kapat);
process.on('SIGTERM', kapat);
process.on('exit', () => depo.kilitBirak());
