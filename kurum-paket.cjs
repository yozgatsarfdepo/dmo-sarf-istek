// ============================================================
// KURUM PAKETİ — kurumda çalıştırılacak dosyaları tek klasörde toplar
// ============================================================
// Kullanım:
//   node kurum-paket.cjs                  → varsayılan hedefe kopyalar
//   node kurum-paket.cjs "D:\\DMO_istek_kurum"  → başka hedef
//   node kurum-paket.cjs --kontrol        → yalnızca farkları göster, yazma
//
// Davranış:
//   - Yalnızca DEĞİŞEN dosyalar kopyalanır (SHA-256 karşılaştırması).
//   - Hedefte .kurum-paket.json adlı bir liste tutulur. Paketten çıkarılan
//     dosyalar yalnızca bu listede varsa silinir; kullanıcının koyduğu
//     dosyalara (ör. veri klasörü) DOKUNULMAZ.
//   - "veri" klasörü asla pakete girmez (her kurulumun kendi verisi olur).
// ============================================================

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KOK = __dirname;
const MANIFEST = '.kurum-paket.json';

// Pakete girecek tek tek dosyalar (köke göreli).
const DOSYALAR = [
  'veri-sunucu.js',
  'veri-depo.js',
  'package.json',
  'dmo-ayarlar.txt',
  'baslat.cmd',
  'kur-otomatik-baslat.cmd',
  'kaldir-otomatik-baslat.cmd',
  'KURUM-OKU-BENI.txt',
  'README.md'
];

// Klasör olarak tamamen kopyalanacaklar (alt klasörler dahil).
const KLASORLER = ['public'];

// Pakete asla girmeyecek isimler (güvenlik ağı).
const HARIC = [/^veri$/i, /^\.git$/i, /^node_modules$/i, /\.tmp-/i, /\.log$/i, /^\.kurum-paket\.json$/i];

function sha256(tampon) {
  return crypto.createHash('sha256').update(tampon).digest('hex');
}

function oku(rel) {
  return fs.readFileSync(path.join(KOK, rel));
}

function dosyaListesi() {
  const out = new Set();
  for (const f of DOSYALAR) {
    if (fs.existsSync(path.join(KOK, f))) out.add(f.split(path.sep).join('/'));
  }
  for (const klasor of KLASORLER) {
    const kok = path.join(KOK, klasor);
    if (!fs.existsSync(kok)) continue;
    const gez = (dizin, onek) => {
      for (const ad of fs.readdirSync(dizin)) {
        if (HARIC.some(re => re.test(ad))) continue;
        const tam = path.join(dizin, ad);
        const goreli = (onek ? onek + '/' : '') + ad;
        const st = fs.statSync(tam);
        if (st.isDirectory()) gez(tam, goreli);
        else if (st.isFile()) out.add(klasor.split(path.sep).join('/') + '/' + goreli);
      }
    };
    gez(kok, '');
  }
  return out;
}

function boyut(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

function main() {
  const args = process.argv.slice(2);
  const kontrol = args.includes('--kontrol');
  const hedefArg = args.find(a => !a.startsWith('--'));
  const HEDEF = path.resolve(hedefArg || path.join(KOK, '..', 'DMO_istek_kurum'));

  // Hedef kaynak klasörün içindeyse dur (kendi kendini kopyalamasın).
  if (HEDEF === path.resolve(KOK) || HEDEF.startsWith(path.resolve(KOK) + path.sep)) {
    console.error('\n  HATA: hedef klasör kaynak klasörün içinde olamaz.\n  Hedef: ' + HEDEF + '\n');
    process.exit(1);
  }

  const kaynak = dosyaListesi();
  if (!kaynak.size) {
    console.error('\n  HATA: kopyalanacak dosya bulunamadı (' + KOK + ')\n');
    process.exit(1);
  }

  // Hedef klasördeki önceki liste
  let onceki = [];
  try {
    const m = JSON.parse(fs.readFileSync(path.join(HEDEF, MANIFEST), 'utf8'));
    onceki = Array.isArray(m.dosyalar) ? m.dosyalar : [];
  } catch (e) { onceki = []; }

  const yeni = [];
  const guncellenen = [];
  const ayni = [];
  let toplamBayt = 0;

  if (!kontrol) fs.mkdirSync(HEDEF, { recursive: true });

  for (const rel of Array.from(kaynak).sort()) {
    const tampon = oku(rel);
    toplamBayt += tampon.length;
    const hedefTam = path.join(HEDEF, rel.split('/').join(path.sep));
    let eskiTampon = null;
    try { eskiTampon = fs.readFileSync(hedefTam); } catch (e) { eskiTampon = null; }

    if (eskiTampon && sha256(eskiTampon) === sha256(tampon)) {
      ayni.push(rel);
      continue;
    }
    if (eskiTampon) guncellenen.push(rel);
    else yeni.push(rel);

    if (!kontrol) {
      fs.mkdirSync(path.dirname(hedefTam), { recursive: true });
      fs.writeFileSync(hedefTam, tampon);
    }
  }

  // Paketten çıkmış dosyaları sil (yalnızca kendi yazdıklarımızı)
  const silinen = [];
  for (const rel of onceki) {
    if (kaynak.has(rel)) continue;
    if (HARIC.some(re => re.test(path.basename(rel)))) continue;
    const tam = path.join(HEDEF, rel.split('/').join(path.sep));
    if (fs.existsSync(tam)) {
      silinen.push(rel);
      if (!kontrol) {
        try {
          fs.unlinkSync(tam);
          // Boşalan klasörleri temizle (hedef köküne kadar)
          let d = path.dirname(tam);
          while (d.startsWith(HEDEF) && d !== HEDEF) {
            if (fs.readdirSync(d).length === 0) { fs.rmdirSync(d); d = path.dirname(d); }
            else break;
          }
        } catch (e) { /* yoksay */ }
      }
    }
  }

  if (!kontrol) {
    fs.writeFileSync(path.join(HEDEF, MANIFEST), JSON.stringify({
      aciklama: 'Bu liste kurum-paket.cjs tarafından yönetilir. Elle düzenlemeyin.',
      olusturuldu: new Date().toISOString(),
      kaynak: KOK,
      dosyalar: Array.from(kaynak).sort()
    }, null, 2), 'utf8');
  }

  // ---- Rapor ----
  const satir = [];
  satir.push('');
  satir.push('  KURUM PAKETİ' + (kontrol ? '  (kontrol — hiçbir şey yazılmadı)' : ''));
  satir.push('  ' + '-'.repeat(52));
  satir.push('  Kaynak : ' + KOK);
  satir.push('  Hedef  : ' + HEDEF);
  satir.push('  Toplam : ' + kaynak.size + ' dosya · ' + boyut(toplamBayt));
  satir.push('  ' + '-'.repeat(52));
  satir.push('  Yeni       : ' + yeni.length);
  satir.push('  Güncellenen: ' + guncellenen.length);
  satir.push('  Değişmedi  : ' + ayni.length);
  if (silinen.length) satir.push('  Silinen    : ' + silinen.length);
  satir.push('  ' + '-'.repeat(52));

  const goster = (baslik, liste) => {
    if (!liste.length) return;
    satir.push('  ' + baslik + ':');
    liste.forEach(f => satir.push('    · ' + f));
  };
  goster('Yeni dosyalar', yeni);
  goster('Güncellenen dosyalar', guncellenen);
  goster('Silinen dosyalar', silinen);

  if (!yeni.length && !guncellenen.length && !silinen.length) {
    satir.push('  Paket zaten güncel — yapılacak bir şey yok.');
  }
  satir.push('');

  console.log(satir.join('\n'));

  if (!kontrol && (yeni.length || guncellenen.length)) {
    console.log('  Kurumda: klasörü kopyalayın → dmo-ayarlar.txt düzenleyin → baslat.cmd çift tıklayın.\n');
  }
}

main();
