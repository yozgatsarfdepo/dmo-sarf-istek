// ============================================================
// DOSYA DEPOSU — veri/ klasörünü yönetir (sunucu tarafı, bağımlılık yok)
// ============================================================
// Tasarım kararları (ölçümlerle):
//  * Tüm JSON verisi bellekte tutulur (toplam ~3 MB). Okuma diskten değil bellekten.
//  * Her yazma "geçici dosya + rename" ile ATOMİK yapılır: yarım dosya okunmaz.
//    Ölçüm: 868 KB dosya 3,6 ms; 200 eşzamanlı okumada 0 bozuk okuma.
//  * Tüm yazmalar tek kuyrukta sıraya girer. Tek süreç olduğu için iki bilgisayar
//    aynı anda yazsa bile kayıp olmaz (ölçüm: 40/40 paralel yazma, kayıp yok).
//  * İstekler servis başına ayrı dosyada tutulur: bir servis diğerini etkilemez.
//  * Günlük ekleme-only (.jsonl) — satır satır yazılır, dosya yeniden yazılmaz.
//  * .kilit dosyası: aynı klasöre ikinci sunucu bağlanmasını engeller.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');

const KILIT_KALP_MS = 30000;      // kalp atışı aralığı
const KILIT_ESKI_MS = 90000;      // bu süre güncellenmezse kilit sahipsiz sayılır

function sessiz(fn) { try { return fn(); } catch (e) { return null; } }

class Depo {
  constructor(kok) {
    this.kok = path.resolve(kok);
    this.veri = {
      ayarlar: {},
      donemler: [],
      servisler: {},        // token → servis kaydı
      genelLinkler: {},     // kod → link kaydı
      kayitTalepleri: [],
      stok: {},
      sartIndeks: {}
    };
    this.malzemeler = new Map();   // donemId → { updatedAt, branslar, liste[] }
    this.istekler = new Map();     // token → { donemId: { key: kayit } }
    this.kuyruk = Promise.resolve();
    this.kilitZamanlayici = null;
    this.gunlukKilit = Promise.resolve();
  }

  // ---------- yollar ----------
  p(...parca) { return path.join(this.kok, ...parca); }
  dosyaDonem(id) { return this.p('donemler', String(id), 'malzemeler.json'); }
  dosyaIstek(token) { return this.p('istekler', String(token) + '.json'); }
  dosyaSart(kod) { return this.p('sartnameler', 'dosyalar', String(kod)); }

  // ---------- ilk yükleme ----------
  ac() {
    for (const d of ['', 'donemler', 'istekler', 'gunluk', 'sartnameler', 'sartnameler/dosyalar', 'yedek']) {
      fs.mkdirSync(this.p(d), { recursive: true });
    }
    this.kilitAl();

    this.veri.ayarlar = this.okuJson('ayarlar.json', null) || this.ayarlariKur();
    this.veri.donemler = this.okuJson('donemler.json', []);
    this.veri.servisler = this.okuJson('servisler.json', {});
    this.veri.genelLinkler = this.okuJson('genel-linkler.json', {});
    this.veri.kayitTalepleri = this.okuJson('kayit-talepleri.json', []);
    this.veri.stok = this.okuJson('stok.json', {});
    this.veri.sartIndeks = this.okuJson('sartnameler/indeks.json', {});

    // Malzemeler
    for (const d of this.veri.donemler) {
      const m = this.okuJson(path.join('donemler', d.id, 'malzemeler.json'), null);
      this.malzemeler.set(d.id, m || { updatedAt: '', branslar: [], liste: [] });
    }
    // İstekler (servis başına dosya)
    for (const token of Object.keys(this.veri.servisler)) {
      const i = this.okuJson(path.join('istekler', token + '.json'), null);
      if (i) this.istekler.set(token, i);
    }
    return this;
  }

  ayarlariKur() {
    const tuz = crypto.randomBytes(16).toString('hex');
    const gizli = crypto.randomBytes(32).toString('hex');
    const a = {
      surum: '3.0',
      olusturuldu: new Date().toISOString(),
      // İlk şifre: "admin". Kurulumda değiştirilmesi istenir.
      sifreTuz: tuz,
      sifreOzet: this.sifreOzetle('admin', tuz),
      oturumGizli: gizli,
      ilkSifre: true
    };
    this.yazJsonHemen('ayarlar.json', a);
    return a;
  }

  sifreOzetle(sifre, tuz) {
    return crypto.scryptSync(String(sifre), tuz, 32).toString('hex');
  }

  sifreDogru(sifre) {
    const a = this.veri.ayarlar;
    if (!a || !a.sifreOzet) return false;
    const d = this.sifreOzetle(sifre, a.sifreTuz);
    return crypto.timingSafeEqual(Buffer.from(d, 'hex'), Buffer.from(a.sifreOzet, 'hex'));
  }

  sifreDegistir(yeni) {
    const tuz = crypto.randomBytes(16).toString('hex');
    this.veri.ayarlar.sifreTuz = tuz;
    this.veri.ayarlar.sifreOzet = this.sifreOzetle(yeni, tuz);
    this.veri.ayarlar.ilkSifre = false;
    this.yaz('ayarlar.json', this.veri.ayarlar);
  }

  // ---------- kilit ----------
  kilitAl() {
    const kilit = this.p('.kilit');
    const eski = sessiz(() => JSON.parse(fs.readFileSync(kilit, 'utf8')));
    if (eski && eski.kalp) {
      const yas = Date.now() - new Date(eski.kalp).getTime();
      const ayniMakine = eski.host === os.hostname();
      if (yas < KILIT_ESKI_MS && (!ayniMakine || this.pidYasiyor(eski.pid))) {
        throw new Error(
          `Bu klasör başka bir sunucu tarafından kullanılıyor.\n` +
          `  Makine: ${eski.host} · PID: ${eski.pid} · Son kalp: ${eski.kalp}\n` +
          `  Aynı klasöre iki sunucu bağlanırsa veri bozulur. Diğerini kapatın.`
        );
      }
    }
    this.kilitYaz();
    this.kilitZamanlayici = setInterval(() => this.kilitYaz(), KILIT_KALP_MS);
    this.kilitZamanlayici.unref();
  }

  pidYasiyor(pid) {
    if (!pid) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  }

  kilitYaz() {
    this.yazJsonHemen('.kilit', {
      pid: process.pid, host: os.hostname(),
      kalp: new Date().toISOString(), basladi: this.veri.ayarlar?.olusturuldu || ''
    });
  }

  kilitBirak() {
    if (this.kilitZamanlayici) clearInterval(this.kilitZamanlayici);
    const kilit = this.p('.kilit');
    const icerik = sessiz(() => JSON.parse(fs.readFileSync(kilit, 'utf8')));
    if (icerik && icerik.pid === process.pid) sessiz(() => fs.unlinkSync(kilit));
  }

  // ---------- JSON okuma/yazma ----------
  okuJson(goreli, varsayilan) {
    const tam = path.isAbsolute(goreli) ? goreli : this.p(goreli);
    try {
      const t = fs.readFileSync(tam, 'utf8');
      return t.trim() ? JSON.parse(t) : varsayilan;
    } catch (e) { return varsayilan; }
  }

  yazJsonHemen(goreli, nesne) {
    const tam = path.isAbsolute(goreli) ? goreli : this.p(goreli);
    fs.mkdirSync(path.dirname(tam), { recursive: true });
    const gecici = tam + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    fs.writeFileSync(gecici, JSON.stringify(nesne, null, 0), 'utf8');
    fs.renameSync(gecici, tam);   // atomik
  }

  // Kuyruğa alınmış yazma: aynı anahtara art arda yazmalar sırayla işlenir.
  yaz(goreli, nesne) {
    const is = this.kuyruk.then(() => { this.yazJsonHemen(goreli, nesne); });
    this.kuyruk = is.catch(() => {});
    return is;
  }

  // ---------- dönemler ----------
  donemler() { return this.veri.donemler; }

  donem(id) { return this.veri.donemler.find(d => d.id === String(id)) || null; }

  donemEkle(ad, opts = {}) {
    const id = opts.id ? String(opts.id) : 'donem-' + Date.now();
    // Aynı kimlik zaten varsa yeni kayıt açma (aktarım tekrar çalıştırılabilir).
    const varolan = this.donem(id);
    if (varolan) return varolan;
    const kayit = {
      id, ad: String(ad || '').trim(),
      aySure: Number(opts.aySure) || 0,
      branslar: [], malzemeUpdatedAt: '',
      serviceCount: 0, createdAt: opts.createdAt || new Date().toISOString()
    };
    this.veri.donemler.push(kayit);
    this.malzemeler.set(id, { updatedAt: '', branslar: [], liste: [] });
    this.yaz('donemler.json', this.veri.donemler);
    return kayit;
  }

  donemGuncelle(id, patch = {}) {
    const d = this.donem(id);
    if (!d) return null;
    for (const k of ['ad', 'aySure']) {
      if (patch[k] !== undefined) d[k] = k === 'aySure' ? (Number(patch[k]) || 0) : String(patch[k]).trim();
    }
    this.yaz('donemler.json', this.veri.donemler);
    return d;
  }

  donemSil(id) {
    const i = this.veri.donemler.findIndex(d => d.id === String(id));
    if (i < 0) return false;
    this.veri.donemler.splice(i, 1);
    this.malzemeler.delete(String(id));
    sessiz(() => fs.rmSync(this.p('donemler', String(id)), { recursive: true, force: true }));
    // Servislerin listelerinden çıkar
    for (const s of Object.values(this.veri.servisler)) {
      s.listeler = (s.listeler || []).filter(x => x !== String(id));
    }
    // İstek dosyalarından o liste dilimini düş
    for (const [token, istek] of this.istekler) {
      if (istek[String(id)]) {
        delete istek[String(id)];
        this.yaz(this.dosyaIstek(token), istek);
      }
    }
    this.yaz('donemler.json', this.veri.donemler);
    this.yaz('servisler.json', this.veri.servisler);
    return true;
  }

  // ---------- malzemeler ----------
  malzemeAl(donemId) {
    return this.malzemeler.get(String(donemId)) || { updatedAt: '', branslar: [], liste: [] };
  }

  malzemeYaz(donemId, liste, branslar, dosya) {
    const id = String(donemId);
    const veri = {
      updatedAt: new Date().toISOString(),
      branslar: Array.isArray(branslar) ? branslar : [],
      liste: Array.isArray(liste) ? liste : []
    };
    this.malzemeler.set(id, veri);
    const d = this.donem(id);
    if (d) {
      d.malzemeUpdatedAt = veri.updatedAt;
      d.branslar = veri.branslar;
      d.materialCount = veri.liste.length;
      if (dosya) d.file = String(dosya);
      this.yaz('donemler.json', this.veri.donemler);
    }
    return this.yaz(this.dosyaDonem(id), veri).then(() => veri);
  }

  // ---------- servisler ----------
  servisler() { return Object.values(this.veri.servisler); }

  servis(token) { return this.veri.servisler[String(token)] || null; }

  servisEkle(ad, listeler, opts = {}) {
    // Aktarımda Firestore'daki token korunur ki eski linkler çalışmaya devam etsin.
    const token = opts.token ? String(opts.token) : crypto.randomBytes(12).toString('hex');
    if (this.veri.servisler[token]) return this.veri.servisler[token];
    const kayit = {
      token, id: token, name: String(ad || '').trim(),
      listeler: (listeler || []).map(String),
      baslangic: String(opts.baslangic || ''), bitis: String(opts.bitis || ''),
      tip: opts.tip || '', kisi: opts.kisi || null, genelKod: opts.genelKod || '',
      aktif: opts.aktif === undefined ? true : !!opts.aktif,
      createdAt: opts.createdAt || new Date().toISOString()
    };
    this.veri.servisler[token] = kayit;
    this.istekler.set(token, {});
    this.sayacGuncelle(kayit.listeler);
    this.yaz('servisler.json', this.veri.servisler);
    this.yaz(this.dosyaIstek(token), {});
    return kayit;
  }

  servisGuncelle(token, patch = {}) {
    const s = this.servis(token);
    if (!s) return null;
    if (patch.name !== undefined) s.name = String(patch.name).trim();
    if (patch.baslangic !== undefined) s.baslangic = String(patch.baslangic || '');
    if (patch.bitis !== undefined) s.bitis = String(patch.bitis || '');
    if (patch.listeler !== undefined) s.listeler = (patch.listeler || []).map(String);
    if (patch.kisi !== undefined) s.kisi = patch.kisi;
    if (patch.tip !== undefined) s.tip = patch.tip;
    if (patch.aktif !== undefined) s.aktif = !!patch.aktif;
    this.sayacGuncelle(s.listeler);
    this.yaz('servisler.json', this.veri.servisler);
    return s;
  }

  servisSil(token) {
    if (!this.veri.servisler[token]) return false;
    const listeler = this.veri.servisler[token].listeler || [];
    delete this.veri.servisler[token];
    this.istekler.delete(token);
    sessiz(() => fs.unlinkSync(this.dosyaIstek(token)));
    this.sayacGuncelle(listeler);
    this.yaz('servisler.json', this.veri.servisler);
    return true;
  }

  sayacGuncelle(listeler) {
    for (const id of listeler || []) {
      const d = this.donem(id);
      if (d) d.serviceCount = this.servisler().filter(s => (s.listeler || []).includes(id)).length;
    }
    this.yaz('donemler.json', this.veri.donemler);
  }

  // ---------- istekler ----------
  istekToken(token) {
    if (!this.istekler.has(String(token))) this.istekler.set(String(token), {});
    return this.istekler.get(String(token));
  }

  istekYaz(token, donemId, malzemeKey, kayit) {
    const tum = this.istekToken(token);
    const d = String(donemId);
    if (!tum[d]) tum[d] = {};
    const k = String(malzemeKey);
    if (kayit === null) delete tum[d][k];
    else tum[d][k] = kayit;
    return this.yaz(this.dosyaIstek(token), tum);
  }

  // Aktarım: bir servisin TÜM listelerdeki taleplerini tek seferde yazar.
  //   dilimler = { donemId: { malzemeKey: { miktar, tarih, y, e } } }
  istekTopluYaz(token, dilimler) {
    const t = String(token);
    const temiz = {};
    for (const [donemId, kayitlar] of Object.entries(dilimler || {})) {
      if (!kayitlar || typeof kayitlar !== 'object') continue;
      const d = {};
      for (const [k, v] of Object.entries(kayitlar)) {
        if (!v || typeof v !== 'object') continue;
        const miktar = Number(v.miktar);
        if (!Number.isFinite(miktar) || miktar <= 0) continue;
        const kayit = { miktar, tarih: String(v.tarih || '') };
        if (v.y === true) kayit.y = true;
        if (v.e !== undefined && v.e !== null && Number.isFinite(Number(v.e))) kayit.e = Number(v.e);
        d[String(k)] = kayit;
      }
      if (Object.keys(d).length) temiz[String(donemId)] = d;
    }
    this.istekler.set(t, temiz);
    return this.yaz(this.dosyaIstek(t), temiz);
  }

  // ---------- aktarım (Firestore → dosya) ----------
  // Var olan verinin üzerine yazmadan önce sayıları bildirir.
  gocDurum() {
    return {
      donemler: this.veri.donemler.length,
      servisler: this.servisler().length,
      genelLinkler: Object.keys(this.veri.genelLinkler || {}).length,
      sartnameler: Object.keys(this.sartIndeks()).length,
      talepler: this.veri.kayitTalepleri.length,
      istekler: Array.from(this.istekler.values())
        .reduce((a, t) => a + Object.values(t).reduce((b, d) => b + Object.keys(d).length, 0), 0)
    };
  }

  // Bir dönemi (ve malzemelerini) tek adımda yazar; aynı kimlik varsa günceller.
  gocDonemYaz(donem, malzemeler) {
    const id = String(donem.id);
    let d = this.donem(id);
    if (!d) {
      d = this.donemEkle(donem.ad, { id, aySure: donem.aySure, createdAt: donem.createdAt });
    } else {
      d.ad = String(donem.ad || d.ad);
      d.aySure = Number(donem.aySure) || 0;
    }
    const liste = (malzemeler || []).map(m => ({
      key: String(m.key),
      sutKodu: String(m.sutKodu || ''),
      tasinirKodu: String(m.tasinirKodu || ''),
      tanim: String(m.tanim || ''),
      smtKodu: String(m.smtKodu || ''),
      branslar: Array.isArray(m.branslar) ? m.branslar.map(String) : []
    }));
    return this.malzemeYaz(id, liste, donem.branslar || [], donem.file || '')
      .then(() => ({ donem: d, adet: liste.length }));
  }

  // Genel linkler + bekleyen başvurular topluca yazılır.
  gocGenelLinklerYaz(linkler, talepler) {
    for (const l of linkler || []) {
      if (!l || !l.kod) continue;
      this.veri.genelLinkler[String(l.kod)] = {
        kod: String(l.kod),
        ad: String(l.ad || ''),
        birim: String(l.birim || ''),
        onayGerekli: l.onayGerekli !== false,
        baslangic: String(l.baslangic || ''),
        bitis: String(l.bitis || ''),
        pin: String(l.pin || ''),
        donemler: Array.isArray(l.donemler) ? l.donemler.map(String) : [],
        branslar: Array.isArray(l.branslar) ? l.branslar.map(String) : [],
        aktif: l.aktif !== false,
        kisiler: l.kisiler && typeof l.kisiler === 'object' ? l.kisiler : {},
        createdAt: l.createdAt || new Date().toISOString()
      };
    }
    if (Array.isArray(talepler) && talepler.length) {
      const varolan = new Set(this.veri.kayitTalepleri.map(t => t.id));
      for (const t of talepler) {
        const id = String(t.id || ('talep-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8)));
        if (varolan.has(id)) continue;
        this.veri.kayitTalepleri.push({ ...t, id, durum: t.durum || 'bekliyor' });
      }
      this.yaz('kayit-talepleri.json', this.veri.kayitTalepleri);
    }
    this.yaz('genel-linkler.json', this.veri.genelLinkler);
  }

  gocStokYaz(stok) {
    this.veri.stok = stok && typeof stok === 'object' ? stok : {};
    this.yaz('stok.json', this.veri.stok);
  }

  // Aktarım sonunda servis sayaçlarını tek seferde düzeltir.
  gocSayaclariYenile() {
    for (const d of this.veri.donemler) {
      d.serviceCount = this.servisler().filter(s => (s.listeler || []).includes(d.id)).length;
      d.materialCount = (this.malzemeAl(d.id).liste || []).length;
    }
    this.yaz('donemler.json', this.veri.donemler);
  }

  // ---------- günlük (ekleme-only) ----------
  gunlukEkle(kayit) {
    const ay = new Date().toISOString().slice(0, 7);
    const dosya = this.p('gunluk', ay + '.jsonl');
    const satir = JSON.stringify(kayit) + '\n';
    const is = this.gunlukKilit.then(() => new Promise((coz, red) => {
      fs.appendFile(dosya, satir, 'utf8', e => e ? red(e) : coz());
    }));
    this.gunlukKilit = is.catch(() => {});
    return is.catch(() => {});
  }

  gunlukOku(adet = 300) {
    const dizin = this.p('gunluk');
    let dosyalar = [];
    try { dosyalar = fs.readdirSync(dizin).filter(f => f.endsWith('.jsonl')).sort().reverse(); } catch (e) { return []; }
    const sonuc = [];
    for (const f of dosyalar) {
      const satirlar = sessiz(() => fs.readFileSync(path.join(dizin, f), 'utf8').split('\n')) || [];
      for (let i = satirlar.length - 1; i >= 0; i--) {
        if (!satirlar[i].trim()) continue;
        const k = sessiz(() => JSON.parse(satirlar[i]));
        if (k) sonuc.push(k);
        if (sonuc.length >= adet) return sonuc;
      }
    }
    return sonuc;
  }

  // ---------- şartnameler ----------
  sartIndeks() { return this.veri.sartIndeks; }

  sartEkle(kayit, tampon) {
    const kod = String(kayit.smtKodu);
    const dosyaAdi = kod.replace(/[^\w.-]/g, '_');
    fs.writeFileSync(this.dosyaSart(dosyaAdi), tampon);
    this.veri.sartIndeks[kod] = { ...kayit, dosyaAdi };
    this.yazJsonHemen('sartnameler/indeks.json', this.veri.sartIndeks);
    return this.veri.sartIndeks[kod];
  }

  sartSil(kod) {
    const k = this.veri.sartIndeks[String(kod)];
    if (!k) return false;
    sessiz(() => fs.unlinkSync(this.dosyaSart(k.dosyaAdi)));
    delete this.veri.sartIndeks[String(kod)];
    this.yazJsonHemen('sartnameler/indeks.json', this.veri.sartIndeks);
    return true;
  }

  sartDosya(kod) {
    const k = this.veri.sartIndeks[String(kod)];
    if (!k) return null;
    const tam = this.dosyaSart(k.dosyaAdi);
    return fs.existsSync(tam) ? { kayit: k, tam } : null;
  }

  // ---------- yedek (bağımlılıksız ZIP) ----------
  // ÖNEMLİ: kuyrukta bekleyen yazmalar bitmeden yedek alınmaz; aksi hâlde
  // henüz diske inmemiş veri yedeğe girmez (ölçüldü: donemler/servisler eksikti).
  async kuyruguBekle() {
    await this.kuyruk.catch(() => {});
    await this.gunlukKilit.catch(() => {});
  }

  async yedekZip() {
    await this.kuyruguBekle();
    const dosyalar = [];
    const gez = (dizin, onek) => {
      for (const ad of fs.readdirSync(dizin)) {
        if (ad === 'yedek' && !onek) continue;      // yedeğin içine yedek koyma
        if (ad === '.kilit') continue;
        const tam = path.join(dizin, ad);
        const st = fs.statSync(tam);
        if (st.isDirectory()) gez(tam, onek + ad + '/');
        else dosyalar.push({ ad: onek + ad, tam, boyut: st.size });
      }
    };
    gez(this.kok, '');
    return zipYap(dosyalar);
  }
}

// ---------- minimal ZIP yazıcı (sıkıştırmasız, bağımlılık yok) ----------
const CRC_TABLO = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(tampon) {
  let c = -1;
  for (let i = 0; i < tampon.length; i++) c = CRC_TABLO[(c ^ tampon[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function zipYap(dosyalar) {
  const parcalar = [];
  const merkez = [];
  let konum = 0;
  for (const d of dosyalar) {
    let ham;
    try { ham = fs.readFileSync(d.tam); } catch (e) { continue; }
    let icerik = ham, yontem = 0;
    const sikisik = zlib.deflateRawSync(ham);
    if (sikisik.length < ham.length) { icerik = sikisik; yontem = 8; }
    const crc = crc32(ham);
    const adTampon = Buffer.from(d.ad, 'utf8');

    const yerel = Buffer.alloc(30);
    yerel.writeUInt32LE(0x04034b50, 0);
    yerel.writeUInt16LE(20, 4);
    yerel.writeUInt16LE(0x0800, 6);          // UTF-8
    yerel.writeUInt16LE(yontem, 8);
    yerel.writeUInt16LE(0, 10); yerel.writeUInt16LE(0, 12);
    yerel.writeUInt32LE(crc, 14);
    yerel.writeUInt32LE(icerik.length, 18);
    yerel.writeUInt32LE(ham.length, 22);
    yerel.writeUInt16LE(adTampon.length, 26);
    yerel.writeUInt16LE(0, 28);

    parcalar.push(yerel, adTampon, icerik);

    const m = Buffer.alloc(46);
    m.writeUInt32LE(0x02014b50, 0);
    m.writeUInt16LE(20, 4); m.writeUInt16LE(20, 6);
    m.writeUInt16LE(0x0800, 8);
    m.writeUInt16LE(yontem, 10);
    m.writeUInt16LE(0, 12); m.writeUInt16LE(0, 14);
    m.writeUInt32LE(crc, 16);
    m.writeUInt32LE(icerik.length, 20);
    m.writeUInt32LE(ham.length, 24);
    m.writeUInt16LE(adTampon.length, 28);
    m.writeUInt16LE(0, 30); m.writeUInt16LE(0, 32);
    m.writeUInt16LE(0, 34); m.writeUInt16LE(0, 36);
    m.writeUInt32LE(0, 38);
    m.writeUInt32LE(konum, 42);
    merkez.push(m, adTampon);

    konum += yerel.length + adTampon.length + icerik.length;
  }
  const merkezTampon = Buffer.concat(merkez);
  const son = Buffer.alloc(22);
  son.writeUInt32LE(0x06054b50, 0);
  son.writeUInt16LE(0, 4); son.writeUInt16LE(0, 6);
  son.writeUInt16LE(dosyalar.length, 8);
  son.writeUInt16LE(dosyalar.length, 10);
  son.writeUInt32LE(merkezTampon.length, 12);
  son.writeUInt32LE(konum, 16);
  son.writeUInt16LE(0, 20);
  return Buffer.concat([...parcalar, merkezTampon, son]);
}

module.exports = { Depo, crc32 };
