// ============================================================
// AKTARIM — Firestore (internet modu) → dosya (kurum içi mod)
// ============================================================
// Bu modül YALNIZCA kullanıcı "Aktar" düğmesine bastığında yüklenir
// (dinamik import). Normal çalışmada gstatic.com'a hiç istek gitmez;
// kurum ağında program yine de açılır.
//
// Çalışma biçimi:
//   1. Firebase'e yönetici hesabıyla giriş yapılır (sadece okuma)
//   2. Dönemler, malzemeler, servisler, talepler, şartname dosyaları okunur
//   3. Her adım yerel sunucuya (/api/goc/*) gönderilir
//   4. Şartname dosyaları gerçek dosya olarak yazılır (base64 şişmesi yok)
//
// Aynı kimlikler korunur (dönem id, servis token, genel link kodu),
// böylece eski linkler çalışmaya devam eder.
// ============================================================

const FB = 'https://www.gstatic.com/firebasejs/11.0.2';

// Hata mesajlarını anlaşılır hale getirir.
export function gocHata(err) {
  const kod = String((err && (err.code || err.name)) || '');
  const mesaj = String((err && err.message) || err || '');
  if (/Failed to fetch|NetworkError|ERR_NETWORK|importing/i.test(mesaj) ||
      /network-request-failed/i.test(kod)) {
    return 'Firebase dosyalarına (www.gstatic.com) ulaşılamıyor.\n' +
      'Aktarım için internet erişimi olan bir bilgisayar/ağ kullanın.\n' +
      'Kurum ağı bu adresi engelliyorsa aktarımı evde/başka ağda yapın.';
  }
  if (/auth\/invalid-credential|wrong-password|user-not-found/i.test(kod)) {
    return 'E-posta veya şifre hatalı.';
  }
  if (/permission-denied/i.test(kod)) {
    return 'Bu hesap Firestore verilerini okuma yetkisine sahip değil.\n' +
      'firestore.rules içindeki yönetici e-posta listesini kontrol edin.';
  }
  if (/resource-exhausted|quota/i.test(kod + mesaj)) {
    return 'Firestore günlük okuma kotası doldu.\n' +
      'Kota Pasifik saati 00:00\'da (Türkiye 11:00) sıfırlanır. Yarın tekrar deneyin —\n' +
      'aktarım kaldığı yerden değil, baştan çalışır; hedef veri tekrar yazılmaz.';
  }
  return mesaj || 'Bilinmeyen hata';
}

async function sunucu(yol, secenek = {}) {
  const { yontem = 'GET', govde, basliklar, ham } = secenek;
  const h = { ...(basliklar || {}) };
  let body;
  if (ham !== undefined) body = ham;
  else if (govde !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(govde); }
  const yanit = await fetch('/api/goc' + yol, { method: yontem, headers: h, body, credentials: 'same-origin' });
  let veri = null;
  try { veri = await yanit.json(); } catch (e) { veri = null; }
  if (!yanit.ok) throw new Error((veri && veri.hata) || ('Sunucu hatası (' + yanit.status + ')'));
  return veri;
}

function b64Bytes(b64) {
  const ikili = atob(b64);
  const out = new Uint8Array(ikili.length);
  for (let i = 0; i < ikili.length; i++) out[i] = ikili.charCodeAt(i);
  return out;
}

// Firestore'da zaman alanı Timestamp de olabilir, düz metin de.
function zamanMetni(v) {
  if (!v) return '';
  if (typeof v.toDate === 'function') return v.toDate().toISOString();
  if (typeof v === 'object' && typeof v.seconds === 'number') return new Date(v.seconds * 1000).toISOString();
  return String(v);
}

// Malzeme nesnesini dosya modunun beklediği sade biçime çevirir.
function malzemeSadelestir(m) {
  return {
    key: String(m.key === undefined || m.key === null ? '' : m.key),
    sutKodu: String(m.sutKodu || ''),
    tasinirKodu: String(m.tasinirKodu || ''),
    tanim: String(m.tanim || ''),
    smtKodu: String(m.smtKodu || ''),
    branslar: Array.isArray(m.branslar) ? m.branslar.map(String) : []
  };
}

// Talep kaydı mı? (miktar/tarih alanı olan tek kayıt)
function talepKaydi(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && ('miktar' in v || 'tarih' in v);
}

// Firestore publicData.istekler → { donemId: { key: kayit } }
function istekDilimleri(istekler, varsayilanDonemId) {
  const kaynak = istekler && typeof istekler === 'object' ? istekler : {};
  const anahtarlar = Object.keys(kaynak);
  if (!anahtarlar.length) return {};
  // Eski (tek listeli) biçim: düz harita
  if (anahtarlar.every(k => talepKaydi(kaynak[k]))) {
    return varsayilanDonemId ? { [varsayilanDonemId]: { ...kaynak } } : {};
  }
  const out = {};
  for (const k of anahtarlar) {
    const d = kaynak[k];
    if (!d || typeof d !== 'object' || talepKaydi(d)) continue;
    out[k] = { ...d };
  }
  return out;
}

/**
 * Firestore verisini yerel sunucuya aktarır.
 * @param {object} o
 * @param {string} o.eposta  Firebase yönetici e-postası
 * @param {string} o.sifre   Firebase şifresi
 * @param {object} o.yapilandirma firebaseConfig
 * @param {function} o.ilerleme ({asama, oran, mesaj}) => void
 * @param {function} o.iptalMi () => boolean
 * @param {boolean} o.sartnamelerDahil
 */
export async function firestoreAktar(o) {
  const eposta = String(o.eposta || '').trim();
  const sifre = String(o.sifre || '');
  const bildir = typeof o.ilerleme === 'function' ? o.ilerleme : () => {};
  const iptalMi = typeof o.iptalMi === 'function' ? o.iptalMi : () => false;
  const sartDahil = o.sartnamelerDahil !== false;

  bildir({ asama: 'baglanti', oran: 0.02, mesaj: 'Firebase dosyaları indiriliyor…' });

  // Firebase SDK'sı yalnızca burada yüklenir.
  let appMod, authMod, fsMod;
  try {
    [appMod, authMod, fsMod] = await Promise.all([
      import(FB + '/firebase-app.js'),
      import(FB + '/firebase-auth.js'),
      import(FB + '/firebase-firestore.js')
    ]);
  } catch (e) {
    throw new Error('Firebase SDK indirilemedi (www.gstatic.com). ' + gocHata(e));
  }

  bildir({ asama: 'baglanti', oran: 0.05, mesaj: 'Firebase\'e giriş yapılıyor…' });

  const app = appMod.initializeApp(o.yapilandirma, 'goc-' + Date.now());
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);

  try {
    await authMod.signInWithEmailAndPassword(auth, eposta, sifre);
  } catch (e) {
    throw new Error('Giriş yapılamadı: ' + gocHata(e));
  }

  const sonuc = {
    donemler: 0, malzemeler: 0, servisler: 0,
    istekler: 0, sartnameler: 0, sartnameAtlana: 0,
    genelLinkler: 0, talepler: 0, kisiler: 0, uyarilar: []
  };

  try {
    // ---------------- 1. Dönemler ----------------
    bildir({ asama: 'donemler', oran: 0.08, mesaj: 'Dönemler okunuyor…' });
    const donemSnap = await fsMod.getDocs(fsMod.collection(db, 'donemler'));
    const donemler = donemSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    sonuc.donemler = donemler.length;

    const tumServisler = [];
    const tokenler = new Set();

    for (let i = 0; i < donemler.length; i++) {
      if (iptalMi()) throw new Error('Aktarım iptal edildi.');

      const d = donemler[i];
      const oran = 0.10 + (i / Math.max(1, donemler.length)) * 0.45;
      bildir({ asama: 'malzemeler', oran, mesaj: `${d.ad || d.id}: malzemeler okunuyor…` });

      // --- Malzemeler: önce yeni biçim (özet + parçalar), sonra eski alt koleksiyon
      let malzemeler = [];
      try {
        const ozetSnap = await fsMod.getDoc(fsMod.doc(db, 'listeler', d.id));
        if (ozetSnap.exists()) {
          const ozet = ozetSnap.data() || {};
          const adet = Math.max(0, Math.floor(Number(ozet.parcaSayisi) || 0));
          const parcalar = await Promise.all(
            Array.from({ length: adet }, (_, j) => fsMod.getDoc(fsMod.doc(db, 'listeler', d.id, 'parcalar', String(j))))
          );
          parcalar.forEach(p => {
            if (p.exists()) {
              const arr = p.data().materials;
              if (Array.isArray(arr)) malzemeler = malzemeler.concat(arr);
            }
          });
        }
      } catch (e) {
        sonuc.uyarilar.push(`${d.ad || d.id}: liste parçaları okunamadı (${gocHata(e)})`);
      }

      if (!malzemeler.length) {
        try {
          const altSnap = await fsMod.getDocs(fsMod.collection(db, 'donemler', d.id, 'malzemeler'));
          malzemeler = altSnap.docs.map(x => ({ ...(x.data() || {}), key: x.id }));
        } catch (e) {
          sonuc.uyarilar.push(`${d.ad || d.id}: malzemeler okunamadı (${gocHata(e)})`);
        }
      }

      // --- Servisler
      try {
        const svSnap = await fsMod.getDocs(fsMod.collection(db, 'donemler', d.id, 'servisler'));
        svSnap.docs.forEach(x => {
          const s = x.data() || {};
          const token = String(s.token || '');
          if (!token) return;
          if (tokenler.has(token)) return;          // aynı link birden çok listede olabilir
          tokenler.add(token);
          const listeler = Array.isArray(s.listeler) && s.listeler.length ? s.listeler.map(String) : [d.id];
          tumServisler.push({
            token,
            name: String(s.name || ''),
            listeler,
            baslangic: zamanMetni(s.baslangic),
            bitis: zamanMetni(s.bitis),
            tip: s.tip || '',
            kisi: s.kisi || null,
            genelKod: s.genelKod || '',
            aktif: s.aktif !== false,
            createdAt: zamanMetni(s.createdAt)
          });
        });
      } catch (e) {
        sonuc.uyarilar.push(`${d.ad || d.id}: servisler okunamadı (${gocHata(e)})`);
      }

      // --- Yerel sunucuya yaz
      const temiz = malzemeler.map(malzemeSadelestir).filter(m => m.key);
      await sunucu('/donem', {
        yontem: 'POST',
        govde: {
          id: d.id,
          ad: d.ad || d.id,
          aySure: Number(d.aySure) || 0,
          branslar: Array.isArray(d.branslar) ? d.branslar : [],
          file: d.file || '',
          createdAt: zamanMetni(d.createdAt),
          malzemeler: temiz
        }
      });
      sonuc.malzemeler += temiz.length;
      bildir({
        asama: 'malzemeler',
        oran: 0.10 + ((i + 1) / Math.max(1, donemler.length)) * 0.45,
        mesaj: `${d.ad || d.id}: ${temiz.length} malzeme aktarıldı`
      });
    }

    // ---------------- 2. Servisler ----------------
    if (iptalMi()) throw new Error('Aktarım iptal edildi.');
    bildir({ asama: 'servisler', oran: 0.58, mesaj: `${tumServisler.length} servis linki aktarılıyor…` });
    if (tumServisler.length) {
      const sonucS = await sunucu('/servisler', { yontem: 'POST', govde: { servisler: tumServisler } });
      sonuc.servisler = Number(sonucS.eklenen) || 0;
      if (sonucS.atlanan) sonuc.uyarilar.push(`${sonucS.atlanan} servis zaten vardı, atlandı`);
    }

    // ---------------- 3. Talepler (publicData) ----------------
    const tokenListesi = tumServisler.map(s => s.token);
    for (let i = 0; i < tokenListesi.length; i++) {
      if (iptalMi()) throw new Error('Aktarım iptal edildi.');
      const token = tokenListesi[i];
      if (i % 3 === 0) {
        bildir({
          asama: 'istekler',
          oran: 0.60 + (i / Math.max(1, tokenListesi.length)) * 0.15,
          mesaj: `Talepler okunuyor… (${i + 1}/${tokenListesi.length})`
        });
      }
      try {
        const pubSnap = await fsMod.getDoc(fsMod.doc(db, 'publicData', token));
        if (!pubSnap.exists()) continue;
        const pub = pubSnap.data() || {};
        const uyeAnahtarlari = pub.uyeler && typeof pub.uyeler === 'object' ? Object.keys(pub.uyeler) : [];
        const varsayilan = uyeAnahtarlari[0] || pub.donemId || '';
        const dilimler = istekDilimleri(pub.istekler, String(varsayilan));
        if (!Object.keys(dilimler).length) continue;
        const r = await sunucu('/istekler', { yontem: 'POST', govde: { token, dilimler } });
        sonuc.istekler += Number(r.adet) || 0;
      } catch (e) {
        sonuc.uyarilar.push(`Talep okunamadı (${token}): ${gocHata(e)}`);
      }
    }
    bildir({ asama: 'istekler', oran: 0.75, mesaj: `${sonuc.istekler} talep satırı aktarıldı` });

    // ---------------- 4. Genel linkler + başvurular ----------------
    if (iptalMi()) throw new Error('Aktarım iptal edildi.');
    bildir({ asama: 'genel', oran: 0.78, mesaj: 'Genel linkler aktarılıyor…' });
    let linkler = [];
    let talepler = [];
    try {
      const glSnap = await fsMod.getDocs(fsMod.collection(db, 'genelLinkler'));
      linkler = glSnap.docs.map(x => ({ kod: x.id, ...(x.data() || {}) }));
      linkler.forEach(l => { sonuc.kisiler += Object.keys(l.kisiler || {}).length; });
    } catch (e) {
      sonuc.uyarilar.push('Genel linkler okunamadı: ' + gocHata(e));
    }
    try {
      const tSnap = await fsMod.getDocs(
        fsMod.query(fsMod.collection(db, 'kayitTalepleri'), fsMod.where('durum', '==', 'bekliyor'))
      );
      talepler = tSnap.docs.map(x => ({ id: x.id, ...(x.data() || {}) }));
    } catch (e) {
      sonuc.uyarilar.push('Bekleyen başvurular okunamadı: ' + gocHata(e));
    }
    if (linkler.length || talepler.length) {
      const r = await sunucu('/genel-linkler', { yontem: 'POST', govde: { linkler, talepler } });
      sonuc.genelLinkler = Number(r.linkler) || linkler.length;
      sonuc.talepler = Number(r.talepler) || 0;
    }

    // ---------------- 5. Şartnameler (gerçek dosya) ----------------
    if (sartDahil) {
      bildir({ asama: 'sartnameler', oran: 0.82, mesaj: 'Şartname listesi okunuyor…' });
      let sartListe = [];
      try {
        const idxSnap = await fsMod.getDoc(fsMod.doc(db, 'sartnameIndeksi', 'ozet'));
        if (idxSnap.exists()) {
          const idx = idxSnap.data() || {};
          sartListe = Object.keys(idx)
            .filter(k => k.indexOf('k_') === 0)
            .map(k => idx[k])
            .filter(v => v && v.smtKodu);
        }
        if (!sartListe.length) {
          const hepsi = await fsMod.getDocs(fsMod.collection(db, 'sartnameler'));
          sartListe = hepsi.docs.map(x => ({ smtKodu: x.id, ...(x.data() || {}) }));
        }
      } catch (e) {
        sonuc.uyarilar.push('Şartname listesi okunamadı: ' + gocHata(e));
      }

      const toplam = sartListe.length;
      for (let i = 0; i < toplam; i++) {
        if (iptalMi()) throw new Error('Aktarım iptal edildi.');
        const s = sartListe[i];
        const kod = String(s.smtKodu);
        bildir({
          asama: 'sartnameler',
          oran: 0.82 + (i / Math.max(1, toplam)) * 0.15,
          mesaj: `Şartname ${i + 1}/${toplam}: ${s.fileName || kod}`
        });
        try {
          const adet = Math.max(1, Math.floor(Number(s.chunks) || 1));
          const parcalar = await Promise.all(
            Array.from({ length: adet }, (_, j) => fsMod.getDoc(fsMod.doc(db, 'sartnameler', kod, 'parcalar', String(j))))
          );
          let b64 = '';
          parcalar.forEach(p => { if (p.exists()) b64 += String((p.data() || {}).data || ''); });
          if (!b64) { sonuc.sartnameAtlana++; continue; }
          const bayt = b64Bytes(b64);
          await sunucu('/sartname', {
            yontem: 'POST',
            ham: bayt,
            basliklar: {
              'Content-Type': s.contentType || 'application/octet-stream',
              'X-SMT-Kodu': kod,
              'X-Dosya-Adi': encodeURIComponent(s.fileName || kod),
              'X-Degisti': String(Number(s.lastModified) || 0)
            }
          });
          sonuc.sartnameler++;
        } catch (e) {
          sonuc.sartnameAtlana++;
          if (sonuc.uyarilar.length < 40) sonuc.uyarilar.push(`${kod}: ${gocHata(e)}`);
        }
      }
      bildir({ asama: 'sartnameler', oran: 0.97, mesaj: `${sonuc.sartnameler} şartname aktarıldı` });
    }

    // ---------------- 6. Stok hafızası ----------------
    try {
      const stokSnap = await fsMod.getDoc(fsMod.doc(db, 'stokHafiza', 'ozet'));
      if (stokSnap.exists()) {
        const stok = (stokSnap.data() || {}).map;
        if (stok && Object.keys(stok).length) await sunucu('/stok', { yontem: 'POST', govde: { stok } });
      }
    } catch (e) { /* stok kritik değil */ }

    // ---------------- 7. Bitiş ----------------
    bildir({ asama: 'bitti', oran: 0.99, mesaj: 'Sunucu verisi tamamlanıyor…' });
    const bitti = await sunucu('/bitti', { yontem: 'POST', govde: sonuc });
    sonuc.hedef = bitti.hedef;
    bildir({ asama: 'bitti', oran: 1, mesaj: 'Aktarım tamamlandı' });
    return sonuc;
  } finally {
    try { await authMod.signOut(auth); } catch (e) { /* yoksay */ }
    try { await appMod.deleteApp(app); } catch (e) { /* yoksay */ }
  }
}

// Yerel (dosya) modda hâlihazırda ne var?
export async function hedefDurum() {
  return sunucu('/durum');
}
