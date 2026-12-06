// ============================================================
// FIREBASE AYARLARI
// ============================================================

export const firebaseConfig = {
  apiKey: "AIzaSyCQH8ak0UCJI0HZuVlD_NTVZbK-xbveeX0",
  authDomain: "dmo-sarf-ist.firebaseapp.com",
  projectId: "dmo-sarf-ist",
  storageBucket: "dmo-sarf-ist.firebasestorage.app",
  messagingSenderId: "495327514102",
  appId: "1:495327514102:web:9c424ae7b8ccc018ce4bd7"
};

// Ayar yapılmış mı? (apiKey ve projectId boşsa uygulama kurulum ekranı gösterir)
export function isFirebaseConfigured() {
  const c = firebaseConfig;
  return !!(String(c.apiKey || '').trim() && String(c.projectId || '').trim());
}

// Yönetici panelinde gösterilecek başlık (isteğe bağlı)
export const APP_TITLE = 'A Grubu Tıbbi Sarf Malzeme İstek Sistemi';

// Servis portalı linklerinin adresi.
//
// Kural: panel hangi adresten açıldıysa linkler de o adresi gösterir. Böylece
// hangi adresi (web.app / firebaseapp.com / kendi alan adınız) dağıtırsanız
// linkler de onunla aynı olur, karışıklık çıkmaz.
//   https://dmo-sarf-ist.web.app/        → https://dmo-sarf-ist.web.app/service?token=…
//   https://dmo-sarf-ist.firebaseapp.com/ → …firebaseapp.com/service?token=…
//
// Yerel çalışma (localhost, 127.0.0.1) ve kurum ağında engellenen onrender.com
// adreslerinde ise linkler aşağıdaki sabit adrese düşer.
//   https://dmo-sarf-ist.web.app/service?token=<token>
//
// Genel (personel) link adresi de aynı değerden türetilir:
//   https://dmo-sarf-ist.web.app/genel?kod=<kod>
export const VARSAYILAN_PORTAL_BASE = 'https://dmo-sarf-ist.web.app/service?token={token}';

// Link üretiminde kullanılmayacak adresler (yerel önizleme + engellenen alan adı).
function yerelAdres(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return true;
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '0.0.0.0') return true;
  if (h.endsWith('.local') || h.endsWith('.localhost')) return true;
  if (h.endsWith('.onrender.com')) return true;
  return false;
}

function portalTaban() {
  try {
    const proto = String(location.protocol || '');
    if ((proto === 'http:' || proto === 'https:') && !yerelAdres(location.hostname)) {
      return location.origin + '/service?token={token}';
    }
  } catch (e) { /* yoksay */ }
  return VARSAYILAN_PORTAL_BASE;
}

export const PORTAL_BASE_URL = portalTaban();

// Panelde "linkler şu adresi gösteriyor" bilgisini göstermek için.
export function portalTabanAdresi() {
  try { return new URL(PORTAL_BASE_URL).origin; } catch (e) { return ''; }
}
