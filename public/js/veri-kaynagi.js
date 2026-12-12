// ============================================================
// MOD SEÇİCİ — hangi veri katmanı kullanılacak?
// ============================================================
// Program iki ortamda çalışabilir:
//
//   1) İNTERNET MODU  (Firebase/Firestore)  → data.js
//      Adresler: dmo-sarf-ist.web.app, dmo-sarf-ist.firebaseapp.com
//
//   2) KURUM İÇİ MOD  (yerel dosya sunucusu) → data-dosya.js
//      Adres:    http://192.168.x.x:8080  (sunucu bilgisayarda `npm run veri`)
//
// Seçim otomatik: sayfa açılırken /api/saglik çağrılır. Yanıt gelirse dosya
// modu, gelmezse Firestore kullanılır.
//
// ÖNEMLİ: Firestore modülü YALNIZCA gerektiğinde import edilir. Böylece kurum
// ağı gstatic.com'u engellediğinde tarayıcı o adrese hiç istek yapmaz ve
// program yavaşlamaz/açılmama sorunu yaşamaz.
// ============================================================

const SAGLIK_ZAMAN_ASIMI = 1500;   // ms — yerel sunucu yoksa bu kadar bekle

const dosyaModuVarMi = async () => {
  // Masaüstünden açıldıysa (file://) API yok; doğrudan Firestore.
  if (location.protocol === 'file:') return { var: false };
  const kontrol = typeof AbortController === 'function' ? new AbortController() : null;
  const zamanlayici = kontrol
    ? setTimeout(() => { try { kontrol.abort(); } catch (e) { /* yoksay */ } }, SAGLIK_ZAMAN_ASIMI)
    : null;
  try {
    const yanit = await fetch('/api/saglik', {
      signal: kontrol ? kontrol.signal : undefined,
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (!yanit.ok) return { var: false };
    const v = await yanit.json();
    return { var: !!(v && v.ok && v.mod === 'dosya'), saglik: v };
  } catch (e) {
    return { var: false };
  } finally {
    if (zamanlayici) clearTimeout(zamanlayici);
  }
};

const saglik = await dosyaModuVarMi();
const dosyaModu = saglik.var;
const modul = dosyaModu
  ? await import('./data-dosya.js')
  : await import('./data.js');

// Sunucunun ağ adresleri (kurum içi modda servislere verilecek bağlantı için).
export const SUNUCU_ADRESLERI = Array.isArray(saglik?.saglik?.adresler) ? saglik.saglik.adresler : [];

// Mod bilgisi arayüzde gösterilir (hangi arka uç aktif?).
export const VERI_MODU = dosyaModu ? 'dosya' : 'firebase';
export const VERI_MODU_ADI = dosyaModu ? 'Kurum içi (yerel sunucu)' : 'İnternet (Firestore)';

// Genel link portalı: kimliksiz link okuma.
// Firestore'da genelLinkler herkese açık okunur; dosya modunda sunucu
// aynı bilgiyi kimliksiz olarak döner (kişisel linklere açılan kapı).
const genelLinkOku = modul.genelLinkOku || (async (kod) => modul.getGenelLink(kod));

// Servislere verilecek bağlantı tabanı.
// Kurum içi modda panel "localhost" üzerinden açılmış olsa bile bağlantılar
// sunucunun ağ adresini göstermelidir; aksi halde servis bilgisayarları açamaz.
export function servisLinkTaban() {
  if (!dosyaModu) return '';
  const host = String(location.hostname || '');
  const yerel = /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(host);
  const ip = SUNUCU_ADRESLERI[0];
  const taban = yerel && ip ? `http://${ip}:${location.port || 80}` : location.origin;
  return taban + '/service?token={token}';
}

export default { ...modul, genelLinkOku, VERI_MODU, VERI_MODU_ADI, SUNUCU_ADRESLERI };
