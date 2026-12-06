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
// Yayınlanan site (Firebase Hosting):  https://dmo-sarf-ist.web.app
// Yedek/alternatif yayın (Render):     https://dmo-sarf-istek.onrender.com
//
// Linkler her zaman bu sabit adrese göre üretilir; panel localhost'tan veya
// önizleme adresinden açılsa bile paylaşılan link canlı siteyi gösterir.
//   https://dmo-sarf-ist.web.app/service?token=<token>
//
// Genel (personel) link adresi de bu değerden türetilir:
//   https://dmo-sarf-ist.web.app/genel?kod=<kod>
//
// Firebase Hosting, firebase.json içindeki rewrites sayesinde /service, /genel
// ve /s/<token> adreslerini .html dosyalarına yönlendirir; sorgu parametreleri
// korunur. Yani hem /service?token=… hem /s/<token> biçimi çalışır.
//
// Render'a geri dönmek isterseniz bu satırı şu hale getirip yeniden yayınlayın:
//   https://dmo-sarf-istek.onrender.com/service.html?token={token}
export const PORTAL_BASE_URL = 'https://dmo-sarf-ist.web.app/service?token={token}';
