# A Grubu Tıbbi Sarf Malzeme İstek Sistemi — Firebase

Google Apps Script + Google Sheets sürümünün (yavaş kalan) yerine geçen, **Firebase (Firestore + Auth + Hosting)** üzerinde çalışan sürüm
(yayın adresi: **https://dmo-sarf-ist.web.app**).

- Sayfalar anında açılır (statik HTML/CSS/JS, Google CDN üzerinden dağıtım).
- Veriler Firestore'da tutulur; Google Sheets'in satır satır okuma yavaşlığı yoktur.
- Servis portalı **gerçek zamanlı** çalışır: yönetici bir miktarı değiştirdiğinde portal kendini günceller.
- Yönetici girişi Firebase Authentication (e-posta/şifre) ile korunur.
- Şartname PDF'leri **Firestore**'da parçalı olarak saklanır (ücretli Blaze planı / Storage gerekmez).
- Sol menü gizlenebilir; gizlenince malzeme adı sütunu genişler.
- **Genel link** ile tek bağlantı paylaşılıp personel bazlı talep toplanabilir (bkz. *Genel link — kişi bazlı giriş*).

---

## 1. Dosya yapısı

```
public/                     → Yayınlanan klasör (Firebase Hosting "public")
  index.html                → Admin paneli
  service.html              → Servis portalı
  genel.html                → Genel link (personel) girişi
  _redirects                → (Cloudflare için) kısa yollar
  _headers                  → (Cloudflare için) güvenlik + önbellek başlıkları
  css/admin.css
  css/service.css
  css/genel.css
  js/firebase-config.js     → ⚠️ Firebase ayarlarınızı + PORTAL_BASE_URL'i buraya yazacaksınız
  js/fb.js                  → SDK başlatma
  js/data.js                → Firestore veri katmanı (şartnameler dahil)
  js/util.js                → yardımcılar
  js/print.js               → sayfalı yazdırma (yinelenen başlık + n/N sayfa numarası)
  js/admin.js               → Admin paneli mantığı
  js/service.js             → Servis portalı mantığı
  js/genel.js               → Genel link (kişi girişi / başvuru formu) mantığı
  vendor/xlsx-0.18.5.full.min.js → Excel kütüphanesi (yalnızca gerektiğinde yüklenir)
functions/s/[[token]].js    → (yalnızca Cloudflare) /s/<token> kısa linki
firestore.rules             → ⚠️ Yönetici e-postanızı buraya yazacaksınız
firebase.json               → Hosting yönlendirmeleri + başlıklar + kural dağıtımı
.firebaserc                 → Varsayılan proje (dmo-sarf-ist)
sunucu.js                   → Kurum içi (LAN) sunucu — bağımlılıksız, ortak klasörden yayın
.github/workflows/firebase-hosting.yml → push'ta otomatik yayın (isteğe bağlı)
netlify.toml                → (eski) Netlify yapılandırması, arşiv
legacy-apps-script/         → Eski Google Apps Script sürümü (arşiv)
  Yonlendirme.gs            → Eski ?token= linklerini portala yönlendirir
```

### Performans notları

- Matris tablosu sayfalanır (varsayılan **200 satır**); sayfa boyutu 100/200/500/1000/Tümü.
- Servis portalı da sayfalanır (varsayılan **200 satır**); arama 220 ms geciktirilir.
- Excel kütüphanesi ilk açılışta yüklenmez; yükleme/indirme anında yerelden (`vendor/`), yoksa CDN'den gelir.
- Hücre kaydı tüm tabloyu yeniden çizmez; yalnızca ilgili satır ve toplamlar güncellenir.
- Arama 220 ms geciktirilir; arama metni malzeme yüklenirken bir kez hazırlanır.
- Yönetici girişinde yetki doğrulaması birkaç kez denenir: Firestore jetonu birkaç yüz ms
  gecikmeli yansıdığında yetkili hesap yanlışlıkla "yetkisiz" sayılmaz.
- Malzeme listesi **tek özet + birkaç parça dokümanda** tutulur: 700 malzeme = 700 okuma yerine 1-2 okuma.
- Liste sürümü değişmediyse tarayıcı önbelleğinden gelir; her açılışta yeniden okunmaz.
- Şartname listesi **tek indeks dokümanından** okunur: 548 dosya = 1 okuma.
- Aynı Excel yeniden yüklendiğinde malzeme belgeleri tek tek yazılmaz; özet/parçalar yenilenir.

### Yeni liste biçimine geçiş (tek seferlik)

`listeler` koleksiyonu boşsa, dönem ilk açılışta eski `malzemeler` alt koleksiyonundan
okunur ve otomatik olarak `listeler` özetine + parçalarına taşınır (3.500 malzeme için ~10 sn).
Eski koleksiyon **silinmez**; sorun çıkarsa geri dönüş güvenlidir. Taşıma sonrası aynı
dönemin açılışı **0,4 sn**'ye iner. Silmek isterseniz taşıma tamamlandıktan sonra
`donemler/{id}/malzemeler` alt koleksiyonunu konsoldan temizleyebilirsiniz.

### Yönetici müdahalesi işareti

Yönetici bir servisin/kışının miktarını elle değiştirdiğinde bunu ayırt etmek için:

- **Tabloda:** hücre hafif turuncuya boyanır, solunda ince şerit çıkar ve **kaçtan kaça
  değiştiği** yazılır: `👤 5 → 12 · 07.12.2026 01:05`. Üzerine gelince
  "Yönetici belirledi: 5 → 12" ipucu okunur.
- **Portalda (✅ İsteklerim):** malzeme adının altında turuncu not:
  `👤 yönetici belirledi · önce 5` — ipucunda `Yönetici bu miktarı 5 → 12 olarak değiştirdi`.
  Servis böylece miktarının kendiliğinden değişmediğini görür.
- **Günlükte (`📜 Günlük`):** işlem adı **"Yönetici belirledi"** / **"Yönetici sildi"** olarak
  yazılır, satır turuncu vurgulanır; ayrıntıda `0 → 5`, `5 → 12` gibi değişim durur.
  Servisin kendi girdiği değişiklikler "Güncellendi" kalır.
- **Servis kendi miktarını girdiğinde işaret kendiliğinden kalkar** (servis düzeltmeyi görmüş olur).

**Maliyet:** işaret + önceki değer, istek kaydına eklenen iki kısa alandır
(`y: true`, `e: 5`) → **~8 bayt**. Ölçülen: 1 istek kaydı = 140 bayt; ≈%6 artış. Geçmiş tutulmaz.
Karşılaştırma: dönem malzeme listesi 1,2 MB — 1.000 işaretli hücre toplam ~8 KB,
yani indirmenin **%0,6'sı**. Renklendirme tamamen CSS'tir, veri eklemez.

```
istekler: {
  donemId: {
    // yönetici 5 → 12 yaptı
    "150-03-03-270019097": { miktar: 12, tarih: "2026-12-06T22:05:05.454Z", y: true, e: 5 }
  }
}
```

> Eski kayıtlarda `e` alanı yoktur; onlarda yalnızca `👤🕒 saat` gösterilir, hata vermez.

### Şartname ekranı (ayrı pencere)

Şartname listesi **sol menüde tutulmaz**; üst çubuktaki **📄 Şartnameler** düğmesi
(kısayol: sol menüdeki *5 · Şartnameler → 📄 Şartnameleri Aç*) ile ayrı ekranda açılır.

- Yükleme (dosya / klasör / sürükle-bırak), arama, toplu silme ve depolama göstergesi
  hep bu ekranda; **Esc**, **✕ Kapat** veya arka plana tıklama ile kapanır.
- Menüde yalnızca **dosya sayısı rozeti** ve kısa bir açıklama durur.
- 591 dosyalık liste menüden çıkınca sol menü DOM'u **3.719 → 131 düğüm**'e indi;
  menü kaydırmasında boyama süresi **194 ms → 22 ms** (%89 azalma).
- Malzeme tablosundaki **📄** düğmesi ilgili şartnameyi doğrudan açar (değişmedi).

### Yönetici araçları (üst çubuk)

- **📜 Günlük:** Son 300 değişikliği (dönem, servis, Excel, miktar, İD) kullanıcı ve zamanıyla listeler.
- **📊 Rapor:** Servis ve branş bazında kalem/toplam özeti; en çok talep edilen 15 malzeme; Excel ve yazdırma.
- **🔗 İD:** Stok döküm Excel'indeki `TAŞINIR KODU` + `İD` sütunlarını hafızaya alır, dönem malzemeleriyle eşleştirir ve İD listesini Excel olarak verir.
- Günlük ve İD hafızası yöneticiye özeldir (`gunluk`, `stokHafiza` kuralları).

### Genel link — kişi bazlı giriş

Servis başına ayrı link üretmek yerine **tek bir genel link** paylaşılabilir:

1. Panelde **4 · Genel Link** bölümünden link oluşturun (ad + opsiyonel birim + listeler).
   İsteğe bağlı **başlangıç / bitiş zamanı** ve **PIN** (4-6 hane) girin. Oluştururken link otomatik kopyalanır.
2. Personel `genel?kod=<kod>` adresini açar, **adını listeden seçer** ve kendi
   talebini girer. Kişi, sistemde normal bir servis kaydı gibi temsil edilir
   (`tip: 'kisi'`), bu yüzden istek/matris/Excel/yazdırma akışı aynı çalışır.
3. Listede olmayan kişi **Kayıt ol** formunu doldurur (Doktor / Diğer personel, ünvan,
   branş, ad soyad, birim). Başvuru **⏳ Başvurular** kuyruğuna düşer.
4. Yönetici onayladığında kişi + kendi linki otomatik oluşturulur ve seçilen listelere eklenir.
5. **👥 Kişiler** düğmesiyle kişileri arayın, düzenleyin, pasifleştirin, linkini kopyalayın veya silin.

#### Süreli link (ihale dönemi)

Aynı tarih aralığı mantığı **hem genel linkte hem servis linklerinde** vardır.

- Link oluştururken **Başlangıç / Bitiş** (tarih + saat) girilir; boş bırakılırsa **süresiz** olur.
- Başlangıç gelmediyse de bitiş geçtiyse de portal **salt-okunur**: **yeni istek eklenemez,
  var olan değiştirilemez veya silinemez**; liste görüntülenir, İsteklerim görünür ve **yazdırılabilir**.
- Bu kural hem ekranda (butonlar kilitlenir, uyarı bandı çıkar) hem **Firestore kurallarında**
  (`request.time >= istekBaslangic && request.time < istekBitis`) uygulanır; istemci saati
  değiştirilse bile yazma reddedilir.
- Genel linkte süre sonradan değiştirilirse (`✏️` → tarihler) tüm kişilerin portal belgelerine yayılır.
  Servis linkinde ise **⚙️ Servis Ayarları** kullanılır (link aynı kalır).
- Panelde her link için durum rozeti görünür: `süresiz` / `N gün kaldı` / `N saat sonra` / `süre doldu`.
- Sayfa açıkken süre sınırı geçerse portal 30 saniye içinde kendini kilitler (yenileme gerekmez).

#### Toplu kişi yükleme (Excel)

- **👥 Kişiler → ⬇️ Şablon** ile örnek dosyayı indirin.
  Sütunlar: `Ad Soyad` (ünvansız), `Ünvan`, `Tip (dr/diger)`, `Branş`, `Birim`.
  Şablonda ikinci bir "Açıklama" sayfası bulunur.
- **📥 Excel'den Yükle** ile dosyayı seçin; kişiler **onay beklemeden** oluşturulur.
- Aynı ad + branş ikinci kez eklenmez (o satır atlanır); boş/hatalı satırlar raporlanır.
- Ad alanında ünvan zaten yazılıysa iki kez eklenmez.
- 200 kişilik dosya ~1 saniyede eklenir (yazmalar 400'lük gruplar hâlinde).

**Veri modeli**

```
genelLinkler/{kod}          → ad, birim, aktif, onayGerekli, baslangic, bitis, pin,
                              donemler[], branslar[],
                              kisiler: { <serviceId>: { ad, unvan, brans, birim, tip, token, aktif } }
kayitTalepleri/{talepId}    → kod, ad, unvan, tip, brans, birim, durum, createdAt
donemler/{d}/servisler/{id} → mevcut kayıt + tip:'kisi', kisi:{...}, genelKod
publicData/{token}          → mevcut kayıt + tip:'kisi', kisi:{...}, genelKod, istekBitis (Timestamp)
```

**Notlar**

- Kişi linki, o kişinin gizli anahtarıdır; genel link ise yalnızca **kayıt kapısıdır**.
- PIN, paylaşılan bilgisayarda yanlış kişi adına girişi azaltır; **güvenlik sınırı değildir**
  (kişinin kendi linki PIN istemez).
- Ortak bilgisayarlarda otomatik giriş yapılmaz: seçimden sonra "Bu siz misiniz?" onayı istenir.
- Kişi girişinde taahhüt metni **tekil** yazılır ("tarafımdan … taahhüt ederim").

#### Görünüm seçici (opsiyonel)

Tabloda `⚙️` düğmesi, **Servis / Branş / Kişi** görünüm seçicisini açar (tercih tarayıcıda saklanır,
varsayılan kapalı). Kişi sayısı arttığında:

| Görünüm | Kolonlar | Düzenleme |
|---|---|---|
| **Servis** | Tüm servisler + kişiler (👤) | Açık |
| **Kişi** | Yalnızca kişiler | Açık |
| **Branş** | Kişiler branşına göre toplanır; servisler tek "Servisler" kolonunda | **Salt-okunur** (toplam gösterilir) |

Excel çıktısı ekrandaki görünümü izler.

#### Gerekli kurallar (yayınlanmazsa özellik çalışmaz)

```js
match /genelLinkler/{kod} {
  allow get: if true;          // portal kodu doğrular, kişi listesini okur
  allow list, write: if isAdmin();
}

match /kayitTalepleri/{talep} {
  allow create: if request.resource.data.keys().hasOnly(
                    ['kod', 'ad', 'unvan', 'tip', 'brans', 'birim', 'durum', 'createdAt'])
      && request.resource.data.durum == 'bekliyor'
      && request.resource.data.tip in ['dr', 'diger']
      && request.resource.data.ad is string
      && request.resource.data.ad.size() >= 3
      && request.resource.data.ad.size() <= 80
      && request.resource.data.kod is string
      && get(/databases/$(database)/documents/genelLinkler/$(request.resource.data.kod)).data.aktif == true;
  allow read, update, delete: if isAdmin();
}
```

**Süreli link için `publicData` bloğu** (başlangıç gelmediyse veya bitiş geçtiyse portal yazamaz):

```js
match /publicData/{token} {
  function isPortalUpdate() {
    let after = request.resource.data;
    let before = resource.data;
    return after.diff(before).affectedKeys().hasOnly(['istekler'])
        && after.donemId == before.donemId
        && after.serviceId == before.serviceId
        && after.name == before.name
        && after.istekler is map
        && after.istekler.size() <= 5000;
  }

  function sureGecerli() {
    let d = resource.data;
    return (!('istekBaslangic' in d) || d.istekBaslangic == null
            || request.time >= d.istekBaslangic)
        && (!('istekBitis' in d) || d.istekBitis == null
            || request.time < d.istekBitis);
  }

  allow get: if true;
  allow list: if isAdmin();
  allow create, delete: if isAdmin();
  allow update: if isAdmin() || (isPortalUpdate() && sureGecerli());
}
```

#### Geri dönüş (yedek)

Bu özellik öncesi sürüm iki yerde saklanır:

- Git: `v2.2-kisi-oncesi` etiketi ve `yedek/v2.2-kisi-oncesi` dalı (uzak sunucuda da var)
- Yerel: `DMO_Ihale_Istek_YEDEK_v2.2_*.zip` (proje kökünün bir üstünde)

Eski sürüme dönmek için:

```powershell
git checkout yedek/v2.2-kisi-oncesi
git push origin HEAD:main --force   # dikkat: main'i geri alır
```

veya tek dosya bazında: `git checkout v2.2-kisi-oncesi -- public/js/admin.js`

---

## 2. Firebase kurulumu (tek seferlik)

1. <https://console.firebase.google.com> → **Proje ekle**.
2. Proje içinde **Web uygulaması ekle** (`</>` simgesi) → uygulama adı verin.
3. Ekranda görünen `firebaseConfig` nesnesini kopyalayıp
   [`public/js/firebase-config.js`](public/js/firebase-config.js) içine yapıştırın.
4. **Authentication → Başlarken → Sign-in method → E-posta/Şifre**'yi etkinleştirin.
5. **Authentication → Kullanıcılar → Kullanıcı ekle** ile yönetici hesabını oluşturun
   (ör. `admin@kurum.com` + güçlü bir şifre).
6. **Firestore Database → Veritabanı oluştur** (Production mode).
8. Kural dosyalarındaki e-posta listesini kendi yönetici adresinizle değiştirin:

   - [`firestore.rules`](firestore.rules) → `'admin@ornek.com'` satırı

9. Kuralları dağıtın. `.firebaserc` içinde proje kimliği hazır (**dmo-sarf-ist**):

   ```powershell
   npm i -g firebase-tools
   firebase login
   npm run deploy:rules    # firestore.rules + indexes (storage hedefi kaldırıldı)
   ```

   > ⚠️ **ÖNEMLİ:** `firestore.rules` içindeki `'admin@ornek.com'` satırını **kendi yönetici
   > e-posta adresinizle değiştirmeden** deploy etmeyin — aksi hâlde kendi hesabınız kilitlenir.
   > Mevcut kurallarınız çalışıyorsa e-posta listeniz zaten doğrudur; o durumda yalnızca
   > aşağıdaki blokları eklemeniz yeterlidir.

   **Kuralları CLI olmadan eklemek (en hızlı yol):**
   <https://console.firebase.google.com/project/dmo-sarf-ist/firestore/rules> adresini açın,
   mevcut kural metninin **en altına** (son kapanış parantezinden önce) şu bloğu ekleyip
   **Yayınla**'ya basın:

   ```
   match /sartnameler/{smtKodu} {
     allow get: if true;
     allow list: if isAdmin();
     allow write: if isAdmin();

     match /parcalar/{parca} {
       allow read: if true;
       allow write: if isAdmin();
     }
   }

   match /listeler/{donemId} {
     allow read: if true;
     allow write: if isAdmin();

     match /parcalar/{parca} {
       allow read: if true;
       allow write: if isAdmin();
     }
   }

   match /sartnameIndeksi/{belge} {
     allow read: if true;
     allow write: if isAdmin();
   }

   match /gunluk/{kayit} {
     allow read, write: if isAdmin();
   }

   match /stokHafiza/{belge} {
     allow read, write: if isAdmin();
   }
   ```

   > **Yeni sürüm:** Malzeme listesi `listeler`, şartname listesi `sartnameIndeksi`
   > üzerinden okunur (700 malzeme = 1-2 okuma). Bu bloklar yayınlanmazsa uygulama
   > otomatik olarak eski yönteme düşer; performans kazancı için ekleyin.

   > Panel bunu sizin yerinize de yapar: şartname bölümünde yetki hatası görürseniz
   > **📋 Kural metnini kopyala** düğmesine basın, konsolda yapıştırıp Yayınla deyin.

    `cors.json`:
    ```json
    [{ "origin": ["*"], "method": ["GET", "HEAD", "PUT", "POST"], "maxAgeSeconds": 3600 }]
    ```

---

## 3. Yayınlama (Firebase Hosting)

Site **https://dmo-sarf-ist.web.app** adresinde yayınlanır (statik site, build adımı yok).
`public/` klasörü doğrudan yayınlanır; yönlendirmeler [firebase.json](firebase.json) içindedir.

> **Neden Firebase Hosting?** Kurum ağı `*.onrender.com` adreslerini engelliyor.
> Firebase Hosting, uygulamanın zaten kullandığı **Google/Firebase altyapısının** parçasıdır;
> ek hesap veya ödeme gerekmez, alan adı `*.web.app` olur. Veritabanı (Firestore) aynı kalır —
> yalnızca sitenin dosyaları nereden sunulduğu değişir.

### A) İlk kurulum — kendi bilgisayarınızdan (2 komut)

```powershell
npx --yes firebase-tools login          # bir kez: tarayıcıda Google hesabınızla onaylayın
npm run deploy:hosting                  # public/ klasörünü yayınlar
```

Kuralları da birlikte göndermek isterseniz: `npm run deploy`
(`hosting` + `firestore:rules` + `firestore:indexes`).

Yayın adresi: **https://dmo-sarf-ist.web.app**

### B) GitHub'dan otomatik yayın (Render gibi, isteğe bağlı)

Depoya eklenen [.github/workflows/firebase-hosting.yml](.github/workflows/firebase-hosting.yml)
main dalına yapılan her push'ta siteyi yeniden yayınlar. Tek seferlik kurulum:

1. Firebase Console → ⚙️ **Proje ayarları** → **Hizmet hesapları** → *Yeni özel anahtar oluştur*
   (JSON dosyası iner).
2. GitHub → **Settings → Secrets and variables → Actions → New repository secret**
   - Ad: **`FIREBASE_SERVICE_ACCOUNT`**
   - Değer: indirdiğiniz JSON dosyasının **tam içeriği**
3. Secret eklendikten sonra **Actions** sekmesinden `Firebase Hosting` iş akışını çalıştırın
   (veya main'e bir push yapın).

> Secret tanımlı değilse iş akışı hata vermez; yalnızca "yayın atlandı" uyarısı yazar.

### C) Render (yedek / alternatif)

Render kurulumu kaldırılmadı; kurum ağı dışından erişim veya geri dönüş için durabilir
(**https://dmo-sarf-istek.onrender.com**, Publish Directory: `public`, Build Command: boş).


> **Servis linkleri her zaman yayın adresini gösterir.** Adres
> `public/js/firebase-config.js` içindeki **`PORTAL_BASE_URL`** değerinde sabitlidir
> (`https://dmo-sarf-ist.web.app/service?token={token}`). Bu sayede admin paneli
> `localhost`'tan veya bir önizleme adresinden açılsa bile üretilen/kopyalanan linkler
> canlı siteyi gösterir. **Genel link** adresi de aynı değerden türetilir:
> `https://dmo-sarf-ist.web.app/genel?kod={kod}`.

### 3.1 Servis linkleri (`PORTAL_BASE_URL`)

Servis linklerinin adresi `public/js/firebase-config.js` içindeki **`PORTAL_BASE_URL`**
değerinden gelir. Bu değer **açtığınız adresi izler**: panel hangi adresten açıldıysa
(web.app / firebaseapp.com / kendi alan adınız) üretilen linkler de o adresi gösterir.

```js
// firebase-config.js
export const VARSAYILAN_PORTAL_BASE = 'https://dmo-sarf-ist.web.app/service?token={token}';
export const PORTAL_BASE_URL = portalTaban();   // location.origin + '/service?token={token}'
```

| Panelin açıldığı adres | Üretilen link |
|---|---|
| `https://dmo-sarf-ist.web.app/` | `https://dmo-sarf-ist.web.app/service?token=<token>` |
| `https://dmo-sarf-ist.firebaseapp.com/` | `https://dmo-sarf-ist.firebaseapp.com/service?token=<token>` |
| `https://sarf.kurumadresiniz.com/` | `https://sarf.kurumadresiniz.com/service?token=<token>` |
| `localhost` / `127.0.0.1` / `*.onrender.com` | sabit: `https://dmo-sarf-ist.web.app/...` |

Panelde "**🔗 Linkler şu adresi gösteriyor: …**" satırı hangi adresin kullanıldığını yazar.
**Genel link** adresi de aynı değerden türetilir (`…/genel?kod=<kod>`).

> Hangi adresi dağıtırsanız dağıtın (web.app veya firebaseapp.com) linkler kendi
> dağıtılan adresinizle aynı olur; karışıklık çıkmaz. Yerel önizleme ve kurum ağında
> engellenen `onrender.com` adresinde ise sabit `web.app` adresi kullanılır.

Her iki biçim de çalışır (firebase.json `rewrites`):

| Adres | Sonuç |
|---|---|
| `/service?token=<token>` | Service portalı |
| `/service.html?token=<token>` | Service portalı (birebir aynı dosya) |
| `/s/<token>` | Service portalı — kısa link, `functions/` gerekmez |
| `/genel?kod=<kod>` | Personel girişi |
| `/` | Admin paneli |

> **Neden `?token=`?** Token'ı adres yoluna gömmek yerine sorgu parametresi kullanmak,
> `.html` uzantılı adreslerde ve olası yönlendirmelerde kodun kaybolmasını önler. Sorgu
> biçimi her sunucuda (Firebase, Render, Netlify, yerel önizleme) sorunsuz çalışır.

`npm run emulators` ile yönlendirmeleri **internete çıkmadan** yerelde deneyebilirsiniz
(`http://127.0.0.1:5000`).

> **`/s/<token>` biçimi** Firebase Hosting ve Cloudflare'de çalışır; Render'da çalışmaz.
> Davranışı değiştirmek için `VARSAYILAN_PORTAL_BASE` satırını düzenleyin; açık adresler
> (web.app / firebaseapp.com / kendi alan adı) otomatik olarak kendini kullanır.

> Not: Servis kartında link adresini değiştiren bir arayüz **yoktur**; tek kaynak bu satırdır.
>
> Daha sonra kendi alan adınızı bağlarsanız (Firebase Hosting → **Add custom domain**)
> linkler kendiliğinden o adrese döner, kod değişikliği gerekmez.
> Daha önce dağıtılmış eski Apps Script linkleri (`…/exec?token=…`) gerekiyorsa
> [legacy-apps-script/Yonlendirme.gs](legacy-apps-script/Yonlendirme.gs) dosyasını eski Apps Script
> projesine ekleyip mevcut dağıtımı yeni sürümle güncelleyebilirsiniz; `?token=` kodunu okuyup
> portala yönlendirir.

### Yerel önizleme

```powershell
npm run dev          # http://localhost:5173  (basit statik sunucu)
npm run emulators    # http://127.0.0.1:5000   (Firebase yönlendirmeleri dahil)
```

`npm run emulators` gerçek yayın davranışını taklit eder (`/service`, `/genel`, `/s/<token>`),
internet bağlantısı ve giriş gerektirmez.

Firebase Authentication, `localhost` alan adına izin verir; ek ayar gerekmez.
`dmo-sarf-ist.web.app` ve `dmo-sarf-ist.firebaseapp.com` de yetkili alan adları listesinde
hazır gelir — yeni alan adı eklerseniz **Authentication → Settings → Authorized domains**
listesine eklemeyi unutmayın.

### Kurum ağı bir alan adını engelliyorsa

Kurum ağı `*.web.app` ve `*.firebaseapp.com` adreslerini engelliyorsa en garantili yol
**programı kurum içindeki bir bilgisayardan (ortak klasörden) yayınlamaktır**. Veriler
Firestore'da kalır; yalnızca programın dosyaları LAN'dan sunulur.

#### A) Ortak klasörden yayın (önerilen — alan adı gerekmez)

1. Depoyu bir bilgisayara (sunucu olacak makineye) kopyalayın, örneğin `C:\DMO\`.
   Klasörü doğrudan ortak klasörde de tutabilirsiniz (`\\SUNUCU\Paylasim\DMO\`).
2. O bilgisayarda **Node.js** kurulu olmalı (deploy için zaten gerekiyor).
3. Sunucuyu başlatın:

   ```powershell
   cd C:\DMO
   npm run lan            # = node sunucu.js    (varsayılan port 8080)
   node sunucu.js 80      # standart port (yönetici izni gerekir)
   ```

4. Ekranda yazan **ağ adresini** diğer bilgisayarlar tarayıcıya yazar:

   ```
   DMO Sarf İstek — kurum içi sunucu hazır
   Bu bilgisayar   : http://localhost:8080/
   Ağdaki adres    : http://192.168.1.50:8080/   (Ethernet)
   ```

5. Windows güvenlik duvarı sorarsa **özel ağlarda izin ver** deyin.
6. İlk açılışta bir kez: **Windows Defender Güvenlik Duvarı → Gelen Kuralları → Yeni Kural
   → Bağlantı Noktası → TCP → 8080 → İzin ver**.

| Adres | Sonuç |
|---|---|
| `http://192.168.1.50:8080/` | Admin paneli |
| `http://192.168.1.50:8080/service?token=…` | Servis portalı |
| `http://192.168.1.50:8080/genel?kod=…` | Personel girişi |
| `http://192.168.1.50:8080/s/<token>` | Kısa link biçimi |

Sunucu, Firebase Hosting ile **aynı yönlendirmeleri** yapar; linkler de açıldıkları adresi
gösterdiği için (`PORTAL_BASE_URL = location.origin + …`) paneldeki 📋 düğmeleri otomatik
olarak LAN adresli link üretir.

> **Ölçüldü:** LAN sunucusunda `/`, `/service?token=`, `/genel?kod=`, `/s/<token>`,
> `/service.html?token=`, `js/*.js`, `css/*.css`, `vendor/xlsx…` hepsi **200**;
> bilinmeyen yol **404**. Aynı makineden admin girişi ve 3 dönem sorunsuz açıldı.

**Otomatik başlasın (isteğe bağlı):** `shell:startup` klasörüne kısayol koyun
(`Win+R` → `shell:startup`), hedef:
`cmd /c "cd /d C:\DMO && node sunucu.js 8080"`.
Sunucu bilgisayar uykuya geçmesin: *Güç ve uyku ayarları → Uyku: Hiçbir zaman*.

> **Dosya güncellemesi:** Program dosyaları ortak klasördeyse yeni sürümü **yalnızca bir kez**
> kopyalamak yeterli; tüm bilgisayarlar aynı dosyaları kullanır. Güncelleme sonrası
> `Ctrl+F5` ile yenilemek yeterlidir (sunucu `no-cache` başlığı gönderir).

#### B) Alternatifler

| Seçenek | Yapılan | Sonuç adres | Not |
|---|---|---|---|
| Kendi alan adınız | Firebase Hosting → **Add custom domain** (+DNS) | `https://sarf.kurumadresiniz.com` | Alan adı satın almak gerekir; en kalıcı çözüm |
| GitHub Pages | Depo → Settings → Pages | `https://yozgatsarfdepo.github.io/…` | Yalnızca **kök yol** çalışır (depo adı `<kullanıcı>.github.io` olmalı); `github.io` da engelli olabilir |
| Firebase Hosting (mevcut) | `npm run deploy:hosting` | `https://dmo-sarf-ist.web.app` | Engelli |

> Alan adı engellemesi **tarayıcı tarafında** da olabilir: sayfa hiç açılmıyorsa
> "engelli/blocked" uyarısı görürsünüz.

#### Kurumda yapılacak 3 test (5 dakika)

Hangi yolun çalıştığını kesinleştirmek için tarayıcıda sırayla deneyin:

| Test | Adres | Neyi ölçer |
|---|---|---|
| 1 | `https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js` | Firebase SDK indirilebiliyor mu (**zorunlu**) |
| 2 | `https://firestore.googleapis.com/` (JSON hata sayfası döner) | Veritabanı erişimi (**zorunlu**) |
| 3 | `http://<sunucu-ip>:8080/` | LAN yayını |

- 1 veya 2 açılmıyorsa: uygulama hiçbir yoldan veri okuyamaz. Bu durumda SDK'yı ve
  bağlantıyı kurum ağına açtırmak gerekir (BT birimine `gstatic.com`,
  `firestore.googleapis.com`, `identitytoolkit.googleapis.com` için izin).
- 1 ve 2 açılıyor, 3 açılıyorsa: **A yöntemi çalışır**, başka bir şey gerekmez.

#### Yönetici girişi LAN adresinden

E-posta/şifre girişi `authDomain` kullanmaz; LAN adresinden giriş normalde sorunsuz çalışır
(ölçüldü). Yine de garanti için Firebase Console → **Authentication → Settings →
Authorized domains** listesine sunucunun adresini ekleyebilirsiniz (IP adresi kabul
edilmezse boş verin, gerekmiyor).

---

## 4. Kullanım

### Aynı anda birden çok bilgisayar (eşzamanlı yazma)

Birden çok bilgisayar aynı anda miktar girebilir; her hücre **tek alan** olarak yazılır
(`istekler.<liste>.<malzeme>`), böylece yazımlar birbirini **ezmez**.

| Senaryo (ölçüm, canlı Firestore) | Sonuç |
|---|---|
| Eski yöntem: iki bilgisayar aynı anda `istekler` haritasını yazdı | **biri kayboldu** (`{m1:10}` + `{m2:20}` → yalnız `m2`) |
| Yeni yöntem: iki bilgisayar aynı anda tek alan yazdı | **ikisi de korundu** (`{m1:10, m2:20}`) |
| 8 paralel yazım (farklı malzemeler) | **8/8 başarılı** |
| Yönetici işareti + eski değer (`y`, `e`) | aynı alan içinde saklanır, servis yazınca silinir |
| Tek hücre silme | yalnız o alan silinir, diğer 6 kayıt korunur |

Yazma boyutu da küçüldü: 3.570 kayıtlık harita (~200–500 KB) yerine **tek hücre ≈ 140 bayt**.
Servis portalı `onSnapshot` ile canlı dinlediği için bir bilgisayarın girdiği miktar
diğerlerinde **sayfa yenilemeden** görünür.

> Kural notu: `firestore.rules` içindeki `isPortalUpdate()` değişen **üst anahtarı**
> (`istekler`) denetler; alan düzeyinde yazımda da aynı denetim geçerlidir — kurallarda
> değişiklik **gerekmez**.

### Admin paneli (`/`)

1. Yönetici e-posta/şifre ile giriş yapın.
2. **Dönem oluştur** (ör. "2026 Ağustos") ve **ihale süresini ay olarak** girin (2, 4, 6 … 24).
   Süre; dönem listesinde, başlıkta, servis portalındaki taahhüt metninde ve tüm çıktılarda görünür.
   - **Mevcut dönemi değiştirme:** dönem listesindeki her satırın sağındaki **✏️** düğmesi
     (veya açık dönemde üstteki **✏️ Dönem**) → ad + süre düzenlenir → **💾 Kaydet** (Enter de olur).
     Aktif olmayan bir dönemin ✏️'sine basarsanız önce o dönem açılır, sonra pencere gelir.
   - **İhale süresi isteğe bağlıdır.** Alanı boş bırakıp kaydederseniz yalnızca ad değişir ve süre
     "tanımsız" kalır (panelde `⚠️ ihale süresi tanımsız` yazar, portal metni "ihale süresi boyunca" der).
     1–24 dışında bir değer girilirse `İhale süresi 1-24 ay arasında olmalı` uyarısı çıkar.
   - Kaydedince değişiklik **bütün servis linklerine** (`publicData`) tek seferde yayılır.
   - Eski dönemlerde süre yoktur; bir kez ✏️ → süre → Kaydet yapmanız yeterli.
3. **Excel Yükle** — dosyada şu sütunlar aranır:
   `Malzeme Tanımı`, `Taşınır Kodu`, `SutKodu`, `SMT Kodu`, `Branş (Kategori Adı)`.
   (Sütun adları esnek eşlenir; `Taşınır Kodu` boşsa `SutKodu` anahtar olur.)
4. **Servis Ekle** — servis adını, isterseniz **Başlangıç / Bitiş** tarih-saatini yazın,
   altındaki **"Link hangi listelerde geçerli olsun?"** kutucuklarından bu servisin göreceği
   listeleri işaretleyin (**açık liste varsayılan olarak seçilidir**).
   Tek bir link üretilir ve **işaretlenen tüm listelerde geçerlidir**; her liste için ayrı link gerekmez.
   Tarih aralığı boş bırakılırsa **süresiz** olur.
   - Servis listesinde her satırda süre rozeti görünür: `süresiz` · `3 gün kaldı` ·
     `2 saat sonra` (henüz başlamadı) · `süre doldu`.
   - **⚙️ düğmesi** → *Servis Ayarları*: geçerli listeler **ve** talep tarih aralığı birlikte
     değiştirilir; **link aynı kalır** (dağıtılmış linki yenilemeniz gerekmez).
     Hızlı düğmeler: `+7 / +15 / +30 gün`, `Bitişi kaldır`.
   - **Süre dolduğunda** portal salt-okunur olur: yeni istek eklenemez/değiştirilemez,
     mevcut istekler görüntülenip yazdırılabilir. Bu kural **sunucuda da** denetlenir
     (`firestore.rules` → `sureGecerli`) — tarayıcı saati değiştirilerek atlatılamaz.
   - **🗑** ile servis tek listeden çıkarılır; başka listelerde bağlıysa link oralarda geçerli kalır
     (o listenin talepleri silinir). Son liste de kaldırılırsa link tamamen geçersiz olur.
   - Servis adı değiştirildiğinde bağlı olduğu **tüm listelerdeki** kayıtlar birlikte güncellenir.
5. **Şartname Yükle** — üç yol var:
   - **📄 Dosya Seç:** birden fazla dosya seçilebilir (Word `.docx`/`.doc` veya PDF).
   - **📁 Klasör Seç:** tüm klasör (alt klasörler dahil) taranır, uygun dosyalar tek tek yüklenir.
   - **Sürükle-bırak:** dosya veya klasörü "Dosya veya klasörü buraya bırakın" alanına bırakın.

   **Kod, dosya adından veya klasör adından bulunur.** İki düzen de desteklenir:

   ```
   SMT1044/derin cerrahi.docx        → SMT1044     (klasör adı koddur)
   Sartnameler/SMT1077/arter.docx    → SMT1077     (üst klasörler de taranır)
   SMT123-Şartname.docx              → SMT123      (dosya adı koddur)
   ```

   Kod bulma sırası:
   1. **Dosya adı** dönemdeki bir SMT koduyla eşleşiyor mu? (büyük/küçük harf duyarsız)
   2. Eşleşmiyorsa **en yakın klasörden yukarı doğru** klasör adları denenir (iç içe klasörler dahil).
   3. Hiçbiri eşleşmiyorsa adlardan tahmin edilir: `SMT001-A.docx` → `SMT001`,
      `SMT-001 Şartname.docx` → `SMT-001`; klasör yalnızca rakamsa (`1044`) dönemdeki `SMT1044` ile eşleştirilir.
   4. Bulunan kod dönemde farklı yazılmışsa (`SMT001` ↔ `SMT1` ↔ `SMT-1`) **Excel'deki yazım** kullanılır;
      böylece portal (malzemenin koduyla arar) dosyayı bulur ve "kod eksik" uyarısı yanlış çıkmaz.
   5. Kod hiç bulunamazsa dosya atlanır; hangi **yol** olduğu sonunda listelenir
      (ör. `Sartnameler/arsiv/genel metin.docx`).
   6. `~` ile başlayan Word kilit dosyaları, `Thumbs.db`, `desktop.ini`, `.DS_Store` ve
      desteklenmeyen uzantılar sessizce atlanır.
   Aynı kod iki dosyada varsa **yalnızca ilki** yüklenir ve uyarı verilir.
   Kod alanı yalnızca **tek dosya** seçildiğinde dosya adını geçersiz kılar.
   Yüklenen dosyalar sol panelde listelenir; 📄 ile açılır, 🗑 ile silinir.
   Panel ayrıca **hangi SMT kodlarının şartnamesi eksik** olduğunu gösterir (koda tıklayınca kutuya yazılır).

   **Değişmeyen dosyaları atla** (varsayılan **açık**, `sartAyniAtla` onay kutusu):
   aynı klasörü tekrar yüklediğinizde yalnızca **yeni veya değişmiş** dosyalar yazılır.
   Karşılaştırma üç bilgiyle yapılır: dosya adı + boyut + son değişiklik zamanı
   (`lastModified`). Sonuç özette `N yüklendi · M değişmedi (atlandı)` olarak görünür;
   hiçbiri değişmemişse `6 dosya zaten güncel — yüklenecek yenisi yok` yazar.
   - Dosyayı Word'de açıp **kaydetseniz bile** son değişiklik zamanı yenilenir → yeniden yazılır.
   - Kutuyu **kapatırsanız** tüm dosyalar baştan yazılır (içerik bozulduğundan şüpheleniyorsanız kullanın).
   - `lastModified` bilgisi olmayan eski kayıtlar bir kez yeniden yazılır, sonra normal atlanır.

   **Toplu silme:** her satırın başındaki onay kutusuyla seçim yapılır →
   **🗑 Seçilenleri Sil (N)** yalnızca seçilenleri, **Tümünü Sil** listeyi boşaltır.
   **Tümü** kutusu üç durumludur (hiçbiri / bir kısmı / hepsi). Silme öncesi onay istenir ve
   dosyanın Firestore'daki tüm parçaları tek batch'te temizlenir; silinen dosyaların kotası geri döner.
6. **Ana İstek Tablosu** — hücreye miktar yazınca anında kaydedilir (🕒 saat bilgisi hücre altında görünür).
   Sütun başlığına tıkla → sırala, başlık altındaki kutudan → Dolu/Boş filtrele.
7. **Excel İndir** — "İstek Tablosu" + "İstek Listesi" sekmeleriyle .xlsx çıktısı.
8. **🖨 Çıktı** — hem yazdırma hem Excel için tek pencere:

   | Seçenek | Ne yapar |
   |---|---|
   | **Servisler hariç** | Her malzeme **tek satır**: malzeme toplam miktarı (servis ve branş sütunu yok; Excel çıktısında branş sütunu korunur) |
   | **Servisler dahil** | Her servis **ayrı sütun**, satır sonunda malzeme toplamı |
   | Kapsam | Sadece talebi olanlar (varsayılan) · ekrandaki sıralama/filtre · tüm malzemeler |
   | Yazdırma yönü | **Yatay** (A4 yatay, varsayılan) · **Dikey** (A4 portre) |
   | Ek açıklama | Çıktının altına serbest metin (ör. "İhale komisyonuna sunulmak üzere…") |
   | İmza alanları | Hazırlayan / Kontrol Eden / Onaylayan kutuları |

   Çıktının başında **hastane adı, dönem, ihale süresi (aylık), kalem sayısı ve tarih** ile
   moda göre değişen bir açıklama bulunur (dönem adı zaten "A Grubu" içeriyorsa tekrar yazılmaz):

   | Mod | Açıklama |
   |---|---|
   | **Servisler hariç** | *"Yozgat Şehir Hastanesi'nin 2026 Ağustos 4 aylık döneminde A Grubu tıbbi sarf malzeme ihtiyacı için hazırlanan talep listesidir. Listede toplam **N kalem malzeme hastanemiz tarafından** talep edilmiştir."* — servis sayısı **hiç geçmez** |
   | **Servisler dahil** | *"… Listede toplam N kalem malzeme **hastanemiz sarf depo, Ameliyathane ve Yoğun Bakım servisleri tarafından** talep edilmiştir."* |

   "Servisler dahil" modunda adlar 6 servise kadar tek tek yazılır; daha fazlaysa
   *"hastanemiz sarf depo ve 22 servis tarafından"* şeklinde kısalır. Hiç servis talebi yoksa
   *"hastanemiz sarf depo tarafından"* denir. Tabloda **sıra numarası** ilk sütundadır.
   Aynı seçeneklerle **⬇️ Excel** alınabilir; dosya adı `talep-<dönem>-servisli|servissiz-<tarih>.xlsx`
   olur ve aynı açıklama satırları sayfaya yazılır (kapsam satırında servis sayısı yalnızca dahil modda).

   > Farklı malzemelerin miktarları **toplanmaz** (anlamsız olur). Bu yüzden çıktılarda
   > "genel miktar toplamı" yerine **kalem sayısı** (her iki modda) ve **servis sayısı**
   > (yalnızca "servisler dahil" modunda) gösterilir.

   **Yazdırma davranışı (ortak):** içerik A4 ölçüsüne göre ölçülüp sayfalara bölünür
   ([`public/js/print.js`](public/js/print.js)). Sayfa yönü **Yatay** veya **Dikey** seçilebilir;
   seçilen yöne göre sayfa ölçüsü (297×210 mm / 210×297 mm) ve sütun genişlikleri yeniden hesaplanır.
   Bu sayede üst başlık **her sayfada** yinelenir,
   sağ altta **`2 / 10`** biçiminde sayfa numarası yazılır. İmza kutuları ve taahhüt metni tek
   parça sayılır: biri sayfaya sığmazsa **ikisi birlikte** sonraki sayfaya geçer, böylece
   imzalanan metin her zaman imza kutularıyla aynı sayfada kalır.
   Sayfa numarasını kendimiz bastığımız için tarayıcının yazdırma penceresinde
   **"Üst bilgi ve alt bilgi"** seçeneğini kapatmanız önerilir (yoksa numara iki kez görünür).

### Servis portalı (`/s/<token>`)

1. Link açılır → servis adı ve **liste (dönem)** görünür → **Giriş Yap**.
   Link birden fazla listeye bağlıysa giriş ekranındaki **Liste** kutusundan hangi listede işlem
   yapılacağı seçilir; tek listeye bağlıysa kutu kilitlidir.
2. Branş filtresi + arama ile malzeme bulun → **➕ Ekle** → miktarı girin.
   Şartname varsa **📄** ile açılır.
   > **Arama büyük/küçük harf ve Türkçe karakter duyarsızdır:** `ENJEKTOR`, `enjektör` ve `Enjektör`
   > aynı sonucu verir; `sargi` → *Sargı bezi*, `cozelti` → *ÇÖZELTİ %0,9*. Kod (SutKodu, Taşınır
   > Kodu, SMT) ve malzeme adı birlikte taranır.
3. **İsteklerim** tablosunda tarih/saat ile listelenir; **✏️** ile miktar **güncellenir**, 🗑 ile silinir.
4. Üstteki **Liste** kutusundan (ya da **🔄 Servisi Değiştir** ile yeni link girerek) başka bir
   listeye geçilebilir. **Her listenin talepleri ayrı tutulur**; bir listede girilen miktar
   diğer listeye yazılmaz. Link değişmeden geçiş yapıldığı için servis tek linkle çalışır.
5. **İsteklerim** tablosunda satırlar tek satır yüksekliğindedir: **SutKodu / Taşınır Kodu**
   hücresinde yalnızca ilk kod yazılır, hücrede birden fazla kod varsa **turuncu `+N` rozeti**
   görünür (üzerine gelince tüm kodlar okunur). Aynı gösterim **Malzeme Listesi**'nde ve yönetici
   ana tablosunda da geçerlidir; **yazdırma çıktısında tüm kodlar** alt alta yazılmaya devam eder.
6. Listenin altında **📌 Taahhüt** kutusu **portalda gösterilmez** (tablo alanını daraltmaması için);
   taahhüt metni ve imza alanları yalnızca **yazdırma çıktısında** yer alır (kalem sayısı ve ay
   sayısı çıktı alınırken hesaplanır):
   *"Yukarıda listelenen N kalem malzeme, Ameliyathane servisinin 4 aylık ihtiyacı için tarafımızdan
   talep edilmiştir. Söz konusu malzemeleri 4 ay boyunca kullanacağımızı ve miktarların servisimizin
   gerçek ihtiyacına uygun olduğunu beyan ve taahhüt ederiz."* Altında İstekte Bulunan / Servis
   Sorumlusu / Tarih imza alanları vardır.
7. **Yazdır** → **Yön** kutusundan A4 **yatay** (varsayılan) veya **dikey** seçilir; başlıkta dönem + **aylık ihale**, tabloda **sıra numarası**, tablo altında
   *"Toplam N kalem malzeme · 4 aylık ihtiyaç"* satırı ve **taahhüt metni** + imza kutuları bulunur.
   Birden fazla sayfa gerekiyorsa üst başlık her sayfada yinelenir, sağ altta **`2 / 10`** biçiminde
   sayfa numarası çıkar; taahhüt metni ile imza kutuları **tek parça** sayılır — imza kutuları
   sonraki sayfaya geçerse taahhüt metni de onlarla birlikte gider.
8. **İmza kutuları** — iki alan vardır:
   - **İmza:** toplam kutu sayısı. **Üst sınır yoktur** (0–istediğiniz kadar).
   - **Satırdaki kutu:** her satırda kaç kutu olacağı. **Boş bırakılırsa** kutular dengeli
     dağıtılır (4'e kadar tek satır; 5 → 3+2, 6 → 3+3, 8 → 4+4, 10 → 5+5, 12 → 4+4+4,
     13 → 5+5+3, 25 → 5×5).

   Kutular **esnemez**, hepsi eşit genişliktedir ve son satır üsttekilere göre ortalanır.
   Etiket **yalnızca ilk kutuda** (*Servis Sorumlusu*) yazar; diğer kartlar boş imza alanıdır.
   Kutular sayfaya sığmazsa satır satır sonraki sayfaya taşar; **taahhüt metni her zaman
   ilk imza satırıyla aynı sayfada** kalır.

   | İmza | Otomatik yerleşim |
   |---|---|
   | 1–4 | tek satır |
   | 5 | 3 + 2 (alt ortalı) |
   | 6 | 3 + 3 |
   | 8 | 4 + 4 |
   | 10 | 5 + 5 |
   | 12 | 4 + 4 + 4 |
   | 13 | 5 + 5 + 3 |

9. 📄 butonu şartnameyi açar: **Word (.docx)** dosyaları biçimlendirmesiyle birlikte pencere içinde
   görüntülenir (tablo/başlıklar korunur), PDF'ler yeni sekmede açılır, eski `.doc` dosyaları indirilir.
   Önizleme penceresindeki **⬇ İndir** ile orijinal dosya alınabilir.
10. **Kullanım kılavuzu** — portaldaki **❓ Nasıl Kullanılır** düğmesi adım adım anlatımı açar.
    İlk girişte üstte kısa bir bilgilendirme şeridi de çıkar; **Anladım** denince tarayıcıda
    hatırlanır ve bir daha görünmez (düğmeden her zaman açılabilir).

---

## 5. Arayüz yerleşimi

**Admin paneli** iki sütunlu tam ekran düzendir; sayfa kaymaz, yalnızca tablo kendi içinde kayar.

- Sol panel: dönemler, Excel, servisler, şartnameler. Üst çubuktaki **« Menüyü gizle** düğmesi
  veya **Ctrl+B** ile gizlenip gösterilir; tercih tarayıcıda hatırlanır (`localStorage`).
  Menü gizliyken düğme **» Menüyü göster** olur (dar ekranda yalnız `»` simgesi görünür).
- **Menü gizlenince** kazanılan genişlik doğrudan **Malzeme Tanımı sütununa** eklenir
  (1440 px ekranda ölçülen: tablo 1.067 px → 1.401 px, Tanım sütunu 421 px → 709 px).
  Görünüm seçici (servis / branş / kişi) açıksa sütun genişlikleri ekrandaki kolon sayısına
  göre yeniden hesaplanır.
- Menü gizliyken henüz dönem seçilmemişse boş ekranda **☰ Menüyü göster** düğmesi çıkar
  (yanlışlıkla kapalı kalan menüde kaybolmamak için).
- Sağ panel: seçili dönemin istek tablosu (başlık + filtre satırı yapışkan).
- **Önemli sütunlar daraltılmaz, tablo yatay kaydırılır.** Malzeme Tanımı en az **340 px**
  (yer varsa 780 px'e kadar genişler), her servis/kişi sütunu en az **84 px** (yer varsa 148 px).
  SutKodu 88, Taşınır Kodu 112, SMT 84, Şartname 72, TOPLAM 96 px **sabittir**.
  Servis veya kişi eklendikçe bu genişliklerin altına inilmez; bunun yerine **yatay kaydırma
  çubuğu** belirir (belirgin, kalın) ve tablo sağa kaydırılır.
  Ölçülen (menü açık, 1.067 px): 2 servis → Tanım 421 px + servis 97 px (sığıyor) ·
  4 servis → Tanım 340 + servis 84 + 56 px kaydırma ·
  10 servis → Tanım 340 + servis 84 + 560 px kaydırma (eskiden Tanım 220 px'e düşüyordu).
- **SutKodu sola, TOPLAM sağa yapışıktır**; yatay kaydırma sırasında ikisi de görünür kalır
  (ölçüldü: 560 px kaydırmada bile konumları değişmedi).
- Servis adına tıklayınca o servisin linki görünür; 📋 ile kopyalanır.
- **Aramalar** (malzeme arama kutusu ve şartname arama) **büyük/küçük harf ve Türkçe karakter
  duyarsızdır**: `ENJEKTOR` = `enjektör` = `Enjektör`, `sargi` = `Sargı`, `cozelti` = `ÇÖZELTİ`.
  Excel yüklerken sütun adları da aynı şekilde eşlenir (`TAŞINIR KODU`, `TasinirKodu` …).

**Servis portalı** tek ekranda sekmelidir: “Malzeme Listesi” ve “İsteklerim”.
Sekme sayesinde iki tablo üst üste uzamaz; her tablo kendi içinde kayar. Üst çubuktaki
**Liste** kutusu servisin bağlı olduğu listeleri gösterir; tek linkle listeler arasında geçiş yapılır.

## 6. Veri modeli

```
donemler/{donemId}
  ad, aySure, createdAt, file, materialCount, serviceCount, branslar[]
  ├─ malzemeler/{materialKey}
  │    key, sutKodu, tasinirKodu, tanim, smtKodu, branslar[], order
  └─ servisler/{serviceId}
       id, name, token, listeler[], createdAt

publicData/{token}          ← portalın okuduğu/yazdığı tek doküman (link başına bir tane)
  name,
  uyeler:   { "<donemId>": { serviceId, ad, aySure, branslar[] } },
  istekler: { "<donemId>": { "<materialKey>": { miktar, tarih } } }

sartnameler/{smtKodu}                 (dosya bilgisi: ad, tür, boyut, parça sayısı)
  └─ parcalar/{i}                    (base64 parçaları, ~384 KB)
```

Tek bir servis linki (`token`) birden fazla **listeye** (döneme) bağlı olabilir: `uyeler` hangi
listelerde geçerli olduğunu, `istekler` ise **liste bazında** girilen miktarları tutar. Böylece
her liste için ayrı link üretmek gerekmez; portal girişte listeyi seçer.

> **Eski (tek listeli) belgeler:** `uyeler` alanı yoktur; `istekler` doğrudan
> `{ "<materialKey>": { miktar, tarih } }` biçimindedir ve belgenin `donemId`'sine aittir.
> [`hubUyeler`](public/js/data.js) / [`hubIstekler`](public/js/data.js) iki biçimi de okur;
> ilk yazmada belge yeni (liste bazlı) biçime dönüştürülür — elle taşıma gerekmez.
> Aynı linke sonradan liste eklemek/çıkarmak için paneldeki **📚** düğmesi kullanılır.

`aySure` = ihale süresi (ay). Dönem oluşturulurken girilir, **✏️ Dönem** ile değiştirilir ve
`syncPublicData` ile tüm servis dokümanlarına yazılır (portaldaki taahhüt metni buradan okur).

> **Eski dönemler:** bu alan eklenmeden önce oluşturulmuş dönemlerde `aySure` yoktur; panel
> "⚠️ ihale süresi tanımsız" gösterir. Dönem satırındaki **✏️** (veya **✏️ Dönem**) → süre → Kaydet
> yapın; tüm servis linkleri otomatik güncellenir. O zamana kadar portal metni "ihale süresi boyunca" der.

`publicData` doküman kimliği servis linkindeki gizli koddur. Kural gereği portal bu dokümanın
**yalnızca `istekler` alanını** değiştirebilir; servis adı, dönem gibi alanlara dokunamaz.

---

## 7. Şartnameler nerede saklanır

Firebase Storage yeni projelerde **Blaze (kredi kartlı) plan** istediği için şartname dosyaları
Firestore'da saklanır — tamamen ücretsiz kotaya dahildir:

- Her dosya ~384 KB'lık base64 parçalara bölünür → `sartnameler/{kod}/parcalar/{i}`
- Dosya bilgisi `sartnameler/{kod}` dokümanında tutulur (ad, tür, boyut, parça sayısı).
- Portal veya admin bir şartname açtığında parçalar indirilip tarayıcıda birleştirilir (blob).
- Kural: herkes okur, yalnızca yönetici yükler/siler.

**Kotayı aşmamak için:** tek dosya sınırı **20 MB**'dir (uygulama engeller).
Ücretsiz Firestore kotası 1 GiB toplam veri + günde 20.000 yazma / 50.000 okuma.
Base64 kodlama ~%33 fazla yer kaplar, bütçe hesabında bunu hesaba katın.

### Gerçek ölçüm (14 MB / 50 dosyalık klasör)

| Ölçüm | Sonuç |
|---|---|
| Klasör | 50 Word dosyası, 14,0 MB (ortalama 287 KB) |
| Firestore'a yazılan | 71 parça, ~18,7 MB (base64 dahil) |
| Panelde görünen | `50 dosya · 14.0 MB · %1.8 kota` |
| Kalan alan | 1005 MB (1 GB üzerinden) |
| Toplu yükleme | 50 dosya sıralı olarak yüklendi, uyarı/hata yok |
| Tek dosya önizleme | 287 KB Word → 257 ms'de biçimli görüntü |

25 MB'lık tam arşiv ≈ 33 MB yer kaplar → 1 GB kotanın **%3'ü**. Yani bu boyutlar için
Firebase yeterli; Neon/Supabase'e geçmenin bir faydası yok.

### Klasör yükleme nasıl çalışır?

- Tarayıcının `webkitdirectory` desteği kullanılır; klasör seçildiğinde alt klasörler de dahil olmak üzere
  tüm dosyalar listelenir. Sürükle-bırakta klasörler `webkitGetAsEntry` ile özyinelemeli taranır.
- Tarama **istemcide** yapılır: sunucuya yalnızca eşleşen dosyalar gider, klasör yapısı saklanmaz.
- Yükleme **3 paralel** akışla yapılır (400+ dosyada sıralıya göre ~3 kat hızlı), ilerleme canlı görünür.
- Sürükle-bırakta da **klasör yolu korunur**: `SMT1044/derin cerrahi.docx` bırakıldığında kod klasörden
  okunur (`webkitGetAsEntry` ile özyinelemeli tarama, 12 seviyeye kadar).
- Dosya başına **1 okuma** yapılır (meta okunur, parça listesi sorgulanmaz) ve bilgi dokümanı
  son parçayla **aynı batch'te** yazılır → 400 dosyalık klasörde ~800 işlem tasarrufu.
- **Kota koruması:** günlük kota dolarsa kalan dosyalar denenmez; özet "kota doldu, yarın sıfırlanır" der.
- Liste alınamazsa (kota/yetki/ağ) panel boş kalmaz: son başarılı liste tarayıcıdan gösterilir,
  hata koduyla birlikte uyarı bandı ve **↻ Tekrar Dene** düğmesi çıkar.
- 12'den fazla dosyada liste içinde **arama** kutusu görünür.

### Tekrar yüklemede atlama (skip) mantığı

Aynı arşivi her seferinde 548 dosyayla yeniden yazmak hem 20.000/gün yazma kotasını yer hem de
birkaç dakika sürer. Bu yüzden yükleme öncesinde her dosya mevcut kayıtla karşılaştırılır:

| Karşılaştırma | Kaynak |
|---|---|
| Dosya adı | `File.name` (bilgi dokümanındaki `name`) |
| Boyut | `File.size` |
| Son değişiklik zamanı | `File.lastModified` (bilgi dokümanındaki `lastModified`) |

Üçü de aynıysa dosya **hiç okunmaz/yazılmaz** (0 okuma, 0 yazma). Farklıysa yeni parçalar yazılır,
artan eski parçalar silinir. Böylece `Dosya Seç` / `Klasör Seç` / sürükle-bırak üçünde de
aynı davranış geçerlidir. 548 dosyalık arşivde yalnızca 3 dosya değiştiyse o 3 dosya yazılır.

Toplu silme dosyaları sırayla işler: her dosya için parçaları + meta tek `writeBatch` içinde
gönderilir (Firestore sınırı 500 işlem; kod 400'lük gruplara böler). İlerleme `Siliniyor 3/10…`
olarak görünür; yetki/kota hatasında döngü durur ve tek özet gösterilir
(`9/10 şartname silindi` + silinemeyenlerin listesi).

### Word (.docx) şartnameleri nasıl görüntülenir?

- Yükleme tarafı biçimden bağımsızdır: `.docx` dosyası da aynı şekilde parçalanıp saklanır.
- Portal 📄 düğmesine basınca dosya indirilip tarayıcıda **mammoth.js** ile HTML'e çevrilir ve
  pencere içinde gösterilir (başlık, paragraf, tablolar korunur). Ek sunucu/kota gerekmez.
- Kütüphane yalnızca ilk görüntülemede CDN'den (`cdn.jsdelivr.net`) yüklenir (~640 KB).
  Kurum ağı CDN'i engelliyorsa pencere "görüntülenemedi" der ve **⬇ İndir** ile dosya alınır.
- Eski ikili biçim (`.doc`) tarayıcıda çevrilemez; doğrudan indirilir.
  Bu dosyaları Word'de "Farklı Kaydet → .docx" yapmanız önerilir.
- Karmaşık Word yerleşimleri (metin kutuları, üstbilgi/altbilgi, alan kodları) birebir çıkmayabilir;
  asıl belge her zaman ⬇ İndir ile alınabilir.

> Daha büyük arşiv gerekiyorsa dosyaları Cloudflare R2 / Workers KV gibi bir depoya
> veya Google Drive'a taşıyabilirsiniz; mevcut kod `data.js` içindeki
> `uploadSartname / readSartname / deleteSartname` fonksiyonları değiştirilerek uyarlanır.

## 8. Güvenlik notları

- Yönetici yetkisi `firestore.rules` içindeki **e-posta listesiyle** verilir.
  Listeye eklenmeyen hesaplar, Authentication'da hesap açmış olsa bile veri okuyamaz/yazamaz.
- Servis portalı kimlik doğrulaması kullanmaz; erişim **24 karakterlik tahmin edilemez token** iledir.
  Bu yüzden token'ları halka açık yerlerde paylaşmayın.
- Malzeme listesi (katalog) herkese okunabilir; miktar/fiyat gibi hassas veriler token altındadır.
- Şifre sıfırlama e-postası Firebase üzerinden gönderilir (varsayılan şablon ile).

---

## 9. Eski Google Apps Script sürümünden geçiş

- Eski dosyalar [`legacy-apps-script/`](legacy-apps-script) klasöründe duruyor; ihtiyaç olursa referans olarak kullanılabilir.
- Google Sheets'teki malzemeler **Excel olarak indirilip** yeni panelde "Excel Yükle" ile içe aktarılabilir.
- Servisler yeniden tanımlanır (her servis için yeni ve daha güvenli token üretilir) → **linkler değişir**,
  servislere yeni linkler gönderilmelidir.
- Süreç tamamlandığında eski Apps Script dağıtımını arşivleyebilirsiniz.

---

## 10. Sorun giderme

| Belirti | Çözüm |
|---|---|
| "Firebase Kurulumu Gerekli" ekranı | `public/js/firebase-config.js` doldurulmamış. |
| Giriş sonrası "yönetici yetkisi yok" | `firestore.rules` içindeki e-posta listesine hesabı ekleyip kuralları dağıtın. |
| Servis linki "geçersiz" diyor | Link yanlış kopyalanmış olabilir; Admin → Servis Tanımları'ndan yeni linki kopyalayın. |
| Şartname bulunamıyor | Dosya adının SMT kodu ile başladığını ve yüklendiğini kontrol edin; sol panelde "N kod eksik" uyarısı eksik kodları listeler. |
| Word önizlemesi açılmıyor | CDN engelli olabilir; **⬇ İndir** ile açın veya dosyayı PDF'e çevirip yükleyin. |
| Excel yüklenmiyor | Sütun adlarını kontrol edin; çok büyük dosyalarda birkaç saniye sürebilir. |
| Dosya yüklenmiyor | Tek dosya 20 MB'dan küçük olmalı; günlük Firestore yazma kotası (20.000) dolmuş olabilir. Paneldeki "%X kota" göstergesine bakın. |
| "Yetki hatası (permission-denied)" / "Şartnameler listelenemedi" | Yayınlanan Firestore kurallarında `sartnameler` bloğu yok. Paneldeki **📋 Kural metnini kopyala** → konsolda yapıştır → **Yayınla**. Yükleme ilk hatada durur, 548 ayrı hata gösterilmez. |
| Yükleme "3/548"de takıldı | Yetki veya kota hatasında yükleme **bilinçli olarak durur** ve tek özet verir; kalan dosyalar denenmez. Sorunu giderdikten sonra klasörü yeniden seçin. |
| "N kod eksik" ama dosyalar yüklü | Dosya/klasör adındaki kod Excel'dekinden farklı olabilir (`SMT001` vs `SMT1`). Aynı sayılır; uyarı sürerse klasör adını Excel'deki kodla birebir yazın. |
| Klasördeki dosya "kod bulunamadı" diyor | Kod ne dosya adında ne klasör adında var. Klasörü kodla adlandırın (`SMT1044`) veya tek dosya seçip üstteki kutuya kodu yazın. |
