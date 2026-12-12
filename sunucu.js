// ============================================================
// KURUM İÇİ (LAN) SUNUCU — bağımlılık yok, tek dosya
// ============================================================
// Amaç: uygulama dosyalarını kurum içindeki bir bilgisayardan (veya doğrudan
// ortak klasörden) yayınlamak. Kurum ağı *.web.app ve *.firebaseapp.com
// adreslerini engellediği için program bu yolla açılır.
//
// Kullanım:
//   1) Bu dosyayı ve public/ klasörünü ortak klasördeki bir bilgisayara koyun
//      (ör. \\SUNUCU\Paylasim\DMO\)
//   2) O bilgisayarda:  node sunucu.js        (varsayılan port 8080)
//      Farklı port:     node sunucu.js 80
//   3) Ekranda yazan adresi diğer bilgisayarlar tarayıcıya yazsın:
//      http://10.0.0.25:8080/
//
// Veriler yine Firebase (Firestore) üzerinde tutulur ve internetten gelir;
// bu sunucu yalnızca programın DOSYALARINI sunar. Ortak klasörden çalıştığı
// için dosyayı güncellemek yeterlidir, her bilgisayara kopyalamak gerekmez.
//
// Not: Bilgisayar kapalıysa/uykuya geçerse diğerleri açamaz. Sunucunun
// "otomatik başlat" olarak kurulması için README'deki adımlara bakın.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.argv[2] || process.env.PORT || 8080);
const KOK = path.join(__dirname, 'public');
const HOST = '0.0.0.0';

const TIP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
};

// Uzantısız adresler (Firebase Hosting ile aynı davranış)
const YONLENDIRME = {
  '/': 'index.html',
  '/admin': 'index.html',
  '/service': 'service.html',
  '/servis': 'service.html',
  '/genel': 'genel.html'
};

function guvenliYol(istek) {
  let yol;
  try { yol = decodeURIComponent(istek.split('?')[0].split('#')[0]); }
  catch (e) { return null; }

  if (YONLENDIRME[yol]) return path.join(KOK, YONLENDIRME[yol]);

  // /s/<token> → service.html (kod adresten okunur)
  if (/^\/s\/[A-Za-z0-9_-]{6,}\/?$/.test(yol)) return path.join(KOK, 'service.html');

  const hedef = path.normalize(path.join(KOK, yol));
  if (!hedef.startsWith(KOK)) return null;   // ../ kaçışını engelle
  return hedef;
}

function yerelAdresler() {
  const list = [];
  for (const [ad, arayuzler] of Object.entries(os.networkInterfaces())) {
    for (const a of arayuzler || []) {
      if (a.family === 'IPv4' && !a.internal) list.push({ ad, ip: a.address });
    }
  }
  return list;
}

const sunucu = http.createServer((req, res) => {
  const hedef = guvenliYol(req.url || '/');
  if (!hedef) { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Geçersiz adres'); }

  fs.stat(hedef, (err, st) => {
    // Uzantısız adres ise .html dene
    if (err && !path.extname(hedef)) return sun(hedef + '.html', res);
    if (err) return yok(res);
    if (st.isDirectory()) return sun(path.join(hedef, 'index.html'), res);
    sun(hedef, res);
  });
});

function yok(res) {
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end('<!doctype html><meta charset="utf-8"><h3>Sayfa bulunamadı</h3>' +
    '<p>Adresi kontrol edin. Ana sayfa: <a href="/">/</a></p>');
}

function sun(dosya, res) {
  fs.stat(dosya, (err, st) => {
    if (err || !st.isFile()) return yok(res);
    const ext = path.extname(dosya).toLowerCase();
    const tip = TIP[ext] || 'application/octet-stream';
    // HTML/JS/CSS önbelleklenmesin: güncelleme anında görünsün.
    // vendor/ (Excel kütüphanesi) uzun süre önbellekte kalabilir.
    const onbellek = dosya.includes(path.sep + 'vendor' + path.sep)
      ? 'public, max-age=2592000'
      : 'no-cache';
    res.writeHead(200, {
      'Content-Type': tip,
      'Cache-Control': onbellek,
      'Content-Length': st.size,
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(dosya).pipe(res);
  });
}

sunucu.listen(PORT, HOST, () => {
  const satirlar = [
    '',
    '  DMO Sarf İstek — kurum içi sunucu hazır',
    '  ------------------------------------------------',
    `  Bu bilgisayar   : http://localhost:${PORT}/`
  ];
  for (const y of yerelAdresler()) satirlar.push(`  Ağdaki adres    : http://${y.ip}:${PORT}/   (${y.ad})`);
  satirlar.push(
    '  ------------------------------------------------',
    `  Klasör          : ${KOK}`,
    '  Durdurmak için  : Ctrl+C',
    ''
  );
  console.log(satirlar.join('\n'));
  if (!fs.existsSync(path.join(KOK, 'index.html'))) {
    console.warn('  UYARI: public/index.html bulunamadı. Bu dosyayı public/ klasörüyle birlikte çalıştırın.');
  }
});

sunucu.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  HATA: ${PORT} portu kullanımda. Başka port deneyin:  node sunucu.js 8081\n`);
  } else {
    console.error('\n  Sunucu hatası:', e.message, '\n');
  }
  process.exit(1);
});
