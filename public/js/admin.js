// ============================================================
// YÖNETİCİ PANELİ
// ============================================================
import {
  configured, dosyaModu, oturumIzle, girisYap, cikisYap, sifreSifirla, sifreDegistir, modEtiketi
} from './oturum.js';
import { firebaseConfig } from './firebase-config.js';
import * as cfgMod from './firebase-config.js';
import api, { servisLinkTaban, SUNUCU_ADRESLERI } from './veri-kaynagi.js';
import { $, toast, esc, fmt, fmtTs, sartKodunuBul, dosyaYolu, downloadObjectUrl, kodHucre, kodTitle, aramaNormal } from './util.js';
import { sayfaliYazdir } from './print.js';

// Kurum içi modda bağlantılar sunucunun ağ adresini gösterir; internet
// modunda yayındaki adres (firebase-config.js) kullanılır.
const PORTAL_BASE_URL = dosyaModu
  ? servisLinkTaban()
  : String((cfgMod && cfgMod.PORTAL_BASE_URL) || '');

// Excel kütüphanesi yalnızca gerektiğinde yüklenir; ilk açılış 861 KB beklemez.
const XLSX_KAYNAKLAR = [
  '/vendor/xlsx-0.18.5.full.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
];
let XLSX = window.XLSX;
let xlsxPromise = null;

function scriptYukle(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error(src));
    document.head.appendChild(s);
  });
}

function ensureXlsx() {
  if (XLSX) return Promise.resolve(true);
  if (!xlsxPromise) {
    xlsxPromise = (async () => {
      for (const src of XLSX_KAYNAKLAR) {
        try {
          await scriptYukle(src);
          if (window.XLSX) { XLSX = window.XLSX; return true; }
        } catch (e) { /* sıradaki kaynağı dene */ }
      }
      xlsxPromise = null;
      return false;
    })();
  }
  return xlsxPromise;
}

const TR_COLLATOR = new Intl.Collator('tr', { numeric: true, sensitivity: 'base' });
const PAGE_SIZES = [100, 200, 500, 1000, 0];

const STATE = {
  user: null,
  donemler: [],
  activeDonemId: null,
  donem: null,
  sortKey: '',
  sortDir: 1,
  colFilters: {},
  pageSize: 200,
  page: 1,
  pageSignature: '',
  gorunum: 'servis',
  gorunumAktif: false,
  lastRender: { rows: [], svcCols: [], grand: 0 }
};

/* ---------------- Ekran yönetimi ---------------- */

function showOnly(id) {
  ['setupPanel', 'loginPanel', 'app'].forEach(x => $(x).classList.toggle('hidden', x !== id));
  document.body.classList.toggle('app-mode', id === 'app');
}

function showLogin(msg) {
  showOnly('loginPanel');
  $('loginError').style.color = '#b91c1c';
  $('loginError').textContent = msg || '';
}

function showApp() {
  showOnly('app');
  $('userEmail').textContent = (STATE.user && STATE.user.email) || '';
  loadDonemler();
  loadGenelLinks();
  // Şartname listesi ayrı ekranda: açılışta yalnızca sayaç (önbellekten) yazılır,
  // 591 satırlık liste arka planda kurulmaz.
  sartSayacYaz(sartCacheOku().length);
  // Aktarım rozeti (kurum içi modda): kaç dönem/servis/şartname var?
  if (window.__gocRozetYenile) window.__gocRozetYenile();
}

function loginErrorText(err) {
  const code = String((err && err.code) || '');
  if (code.includes('invalid-credential') || code.includes('wrong-password') ||
      code.includes('user-not-found') || code.includes('invalid-login')) {
    return 'E-posta veya şifre hatalı.';
  }
  if (code.includes('too-many-requests')) return 'Çok fazla deneme yapıldı. Lütfen biraz bekleyin.';
  if (code.includes('network')) return 'Ağ hatası. İnternet bağlantınızı kontrol edin.';
  if (code.includes('invalid-email')) return 'Geçersiz e-posta adresi.';
  if (code.includes('user-disabled')) return 'Bu hesap devre dışı bırakılmış.';
  return (err && err.message) ? err.message : 'Giriş yapılamadı.';
}

/* ---------------- Kimlik doğrulama ---------------- */

// Girişten hemen sonra Firestore, oturum jetonunu birkaç yüz ms gecikmeyle
// alabilir; bu sırada yapılan okuma "permission-denied" döner. Yetkili bir
// hesabı yanlışlıkla "yetkisiz" saymamak için doğrulama kısa aralıklarla
// birkaç kez denenir.
async function adminDogrula(deneme = 4) {
  let sonHata = null;
  for (let i = 0; i < deneme; i++) {
    try {
      await api.pingAdmin();
      return { ok: true };
    } catch (e) {
      sonHata = e;
      const code = String((e && e.code) || '');
      const gecici = /permission-denied|unauthenticated|unavailable|deadline-exceeded/i.test(code);
      if (!gecici) break;
      if (i < deneme - 1) await new Promise(r => setTimeout(r, 350 * (i + 1)));
    }
  }
  return { ok: false, hata: sonHata };
}

if (!configured) {
  showOnly('setupPanel');
} else {
  // Kurum içi modda e-posta sorulmaz; şifre yerel sunucuda saklanır.
  if (dosyaModu) {
    const h = $('loginModHint');
    if (h) h.textContent = 'Kurum içi mod: yönetici şifresiyle giriş yapın. (mod: ' + modEtiketi() + ')';
    const w = $('loginEmailWrap');
    if (w) w.classList.add('hidden');
    const a = $('loginModAlt');
    if (a) a.innerHTML = 'Şifre sunucu bilgisayarda saklanır. Unuttuysanız o bilgisayarda <b>npm run sifre</b> komutuyla yenileyin.';
  }

  oturumIzle(async user => {
    if (!user) {
      STATE.user = null;
      showLogin('');
      return;
    }
    const sonuc = await adminDogrula();
    if (sonuc.ok) {
      STATE.user = user;
      showApp();
      return;
    }
    STATE.user = null;
    try { await cikisYap(); } catch (_) { /* yoksay */ }
    showLogin(dosyaModu
      ? 'Yönetici oturumu doğrulanamadı. Sayfayı yenileyip tekrar giriş yapın.'
      : 'Bu hesap yönetici yetkisine sahip değil. firestore.rules dosyasındaki e-posta listesine ekleyin.');
  });

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const email = $('loginEmail').value.trim();
    const pass = $('loginPass').value;
    // Kurum içi modda e-posta yok; yalnızca şifre denetlenir.
    if (!dosyaModu && !email) { $('loginError').textContent = 'E-posta ve şifre girin.'; return; }
    if (!pass) { $('loginError').textContent = 'Şifre girin.'; return; }

    $('loginBtn').disabled = true;
    $('loginError').style.color = '#b91c1c';
    $('loginError').textContent = '';
    try {
      const k = await girisYap(email, pass);
      if (k && k.ilkSifre) {
        toast('Varsayılan şifre kullanılıyor. Güvenlik için "Şifre Değiştir" ile değiştirin.');
      }
    } catch (err) {
      $('loginError').textContent = (err && err.code) ? loginErrorText(err) : ((err && err.message) || 'Giriş yapılamadı.');
    } finally {
      $('loginBtn').disabled = false;
    }
  });

  $('forgotBtn').onclick = async () => {
    const email = $('loginEmail').value.trim();
    if (dosyaModu) {
      $('loginError').style.color = '#b45309';
      $('loginError').textContent = 'Kurum içi modda şifre, sunucu bilgisayarda "npm run sifre" komutuyla belirlenir.';
      return;
    }
    if (!email) { $('loginError').textContent = 'Önce e-posta adresinizi yazın.'; return; }
    try {
      await sifreSifirla(email);
      $('loginError').style.color = '#15803d';
      $('loginError').textContent = 'Şifre sıfırlama bağlantısı e-posta adresinize gönderildi.';
    } catch (err) {
      $('loginError').style.color = '#b91c1c';
      $('loginError').textContent = loginErrorText(err);
    }
  };

  $('logoutBtn').onclick = () => cikisYap();
}

/* ---------------- Dönemler ---------------- */

async function loadDonemler() {
  try {
    STATE.donemler = await api.listDonemler();
    renderDonemList();
    renderSvcDonemPicker();
    renderGenelDonemPicker();
  } catch (e) {
    $('donemList').innerHTML = '<div class="hint" style="color:#b91c1c;">Dönemler yüklenemedi: ' + esc(e.message) + '</div>';
  }
}

// Yeni servis eklerken linkin geçerli olacağı listeler (dönemler) seçilir.
function renderSvcDonemPicker() {
  const el = $('svcDonemPicker');
  if (!el) return;
  const list = STATE.donemler || [];
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="svc-donem-h">Link hangi listelerde geçerli olsun?</div>' +
    list.map(d => `<label class="svc-donem-i">
      <input type="checkbox" value="${esc(d.id)}"${d.id === STATE.activeDonemId ? ' checked' : ''}>
      ${esc(d.ad || d.id)}
    </label>`).join('');
}

function seciliListeler() {
  const hepsi = Array.from(document.querySelectorAll('#svcDonemPicker input[type="checkbox"]'));
  const secili = hepsi.filter(x => x.checked).map(x => x.value);
  if (STATE.activeDonemId && !secili.includes(STATE.activeDonemId)) secili.unshift(STATE.activeDonemId);
  return secili;
}

/* ---------------- Genel kayıt linki (kişi bazlı giriş) ---------------- */

let genelLinkler = [];

// Genel link adresi: PORTAL_BASE_URL'den türetilir, böylece panel nereden
// açılırsa açılsın paylaşılan adres canlı siteyi gösterir.
function genelUrl(kod) {
  const k = encodeURIComponent(String(kod || ''));
  const base = String(PORTAL_BASE_URL || '').trim();
  if (base) {
    try {
      const u = new URL(base);
      // ".../service.html?token={token}" → ".../genel?kod=<kod>"
      u.pathname = u.pathname.replace(/[^/]*$/, 'genel');
      u.search = '?kod=' + k;
      u.hash = '';
      return u.toString();
    } catch (e) { /* göreli adres: aşağıya düş */ }
  }
  return location.origin + '/genel?kod=' + k;
}

function renderGenelDonemPicker() {
  const el = $('genelDonemPicker');
  if (!el) return;
  const list = STATE.donemler || [];
  if (!list.length) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="svc-donem-h">Link hangi listelerde geçerli olsun?</div>' +
    list.map(d => `<label class="svc-donem-i">
      <input type="checkbox" value="${esc(d.id)}"${d.id === STATE.activeDonemId ? ' checked' : ''}>
      ${esc(d.ad || d.id)}
    </label>`).join('');
}

async function loadGenelLinks() {  renderGenelDonemPicker();
  try {
    genelLinkler = await api.listGenelLinkler();
    renderGenelLinks();
  } catch (e) {
    genelLinkler = [];
    const el = $('genelList');
    if (el) {
      el.innerHTML = '<div class="hint" style="color:#b91c1c;">Genel linkler okunamadı: ' +
        esc(api.firebaseHata(e)) + '</div>';
    }
  }
  await genelTalepleriYukle();
}

function sureEtiketi(link) {
  const bas = String((link && link.baslangic) || '');
  const basMs = bas ? new Date(bas).getTime() : NaN;
  if (!isNaN(basMs) && Date.now() < basMs) {
    const kalan = basMs - Date.now();
    const gun = Math.floor(kalan / 86400000);
    const saat = Math.floor((kalan % 86400000) / 3600000);
    const metin = gun > 0 ? `${gun} gün sonra` : (saat > 0 ? `${saat} saat sonra` : `${Math.max(1, Math.floor(kalan / 60000))} dk sonra`);
    return { sinif: 'bekliyor', metin };
  }

  const bitis = String((link && link.bitis) || '');
  if (!bitis) return { sinif: 'ok', metin: 'süresiz' };
  const ms = new Date(bitis).getTime();
  if (isNaN(ms)) return { sinif: 'ok', metin: 'süresiz' };
  const kalan = ms - Date.now();
  if (kalan <= 0) return { sinif: 'bitti', metin: 'süre doldu' };
  const gun = Math.floor(kalan / 86400000);
  const saat = Math.floor((kalan % 86400000) / 3600000);
  return {
    sinif: gun <= 3 ? 'yakin' : 'ok',
    metin: gun > 0 ? `${gun} gün kaldı` : (saat > 0 ? `${saat} saat kaldı` : `${Math.max(1, Math.floor(kalan / 60000))} dk kaldı`)
  };
}

function renderGenelLinks() {
  const el = $('genelList');
  if (!el) return;
  const list = genelLinkler || [];
  if ($('genelCountBadge')) $('genelCountBadge').textContent = list.length;

  if (!list.length) {
    el.innerHTML = '<div class="hint">Henüz genel link yok.</div>';
    return;
  }

  el.innerHTML = list.map(l => {
    const kod = String(l.kod || l.id || '');
    const kisi = Object.keys(l.kisiler || {}).length;
    const url = genelUrl(kod);
    const sure = sureEtiketi(l);
    const pin = l.pin ? ' 🔒' : '';
    return `<div class="svc-list-item">
      <span class="name" title="${esc(l.ad || kod)}">${esc(l.ad || kod)}${pin}${l.aktif === false ? ' <i style="color:#b91c1c;font-style:normal;">(kapalı)</i>' : ''}</span>
      <span class="genel-sure ${sure.sinif}" title="${esc(l.bitis ? 'Bitiş: ' + fmtTs(l.bitis) : 'Süre sınırı yok')}">${esc(sure.metin)}</span>
      <span class="br"></span>
      <span class="lists ${kisi ? '' : 'tek'}" title="${kisi} kişi">👥 ${kisi}</span>
      <span class="url" title="${esc(url)}">${esc(url)}</span>
      <button class="btn btn-sm btn-gray" data-kisiler="${esc(kod)}" title="Kişileri yönet">👥</button>
      <button class="btn btn-sm btn-gray" data-gedit="${esc(kod)}" title="Link ayarları (tarih / PIN / ad)">✏️</button>
      <button class="btn btn-sm btn-gray" data-gcopy="${esc(url)}" title="Genel linki kopyala">📋</button>
      <button class="btn btn-sm btn-red" data-gdel="${esc(kod)}" title="Genel linki sil">🗑</button>
    </div>`;
  }).join('');

  el.querySelectorAll('[data-kisiler]').forEach(b => {
    b.onclick = () => openKisiModal(b.dataset.kisiler);
  });
  el.querySelectorAll('[data-gedit]').forEach(b => {
    b.onclick = () => openGenelAyarModal(b.dataset.gedit);
  });
  el.querySelectorAll('[data-gcopy]').forEach(b => {
    b.onclick = async () => {
      const ok = await copyText(b.dataset.gcopy);
      toast(ok ? 'Genel link kopyalandı' : 'Kopyalanamadı — linki elle kopyalayın');
    };
  });
  el.querySelectorAll('[data-gdel]').forEach(b => {
    b.onclick = () => genelLinkSil(b.dataset.gdel);
  });
}

// Tarih/saat alanları için "YYYY-MM-DDTHH:mm" biçimi
function dtYerel(v) {
  const s = String(v || '');
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function openGenelAyarModal(kod) {
  const link = (genelLinkler || []).find(l => String(l.kod || l.id) === kod);
  if (!link) return toast('Link bulunamadı');
  const root = $('modalRoot');

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal" style="width:min(560px,96vw);">
      <h3>✏️ Genel Link Ayarları</h3>
      <label for="ayAd">Link adı</label>
      <input type="text" id="ayAd" value="${esc(link.ad || '')}">
      <label for="ayBirim" style="margin-top:8px;">Birim</label>
      <input type="text" id="ayBirim" value="${esc(link.birim || '')}">
      <label for="ayBas" style="margin-top:8px;">Başlangıç</label>
      <input type="datetime-local" id="ayBas" value="${esc(dtYerel(link.baslangic))}" style="width:100%;">
      <label for="ayBit" style="margin-top:8px;">Bitiş</label>
      <input type="datetime-local" id="ayBit" value="${esc(dtYerel(link.bitis))}" style="width:100%;">
      <label for="ayPin" style="margin-top:8px;">PIN (4-6 hane, boş = yok)</label>
      <input type="text" id="ayPin" inputmode="numeric" maxlength="6" value="${esc(link.pin || '')}">
      <label class="chk" style="margin-top:10px;"><input type="checkbox" id="ayAktif" ${link.aktif === false ? '' : 'checked'}> Link açık (kapatılırsa form ve giriş engellenir)</label>
      <p class="hint" style="margin-top:8px;">Bitiş zamanı geçince personel <b>yeni istek ekleyemez</b>; mevcut isteklerini görüntüleyip yazdırabilir.</p>
      <div class="actions">
        <button class="btn btn-gray" id="ayIptal">İptal</button>
        <button class="btn" id="ayKaydet">Kaydet</button>
      </div>
    </div>
  </div>`;

  const kapat = () => { root.innerHTML = ''; };
  $('ayIptal').onclick = kapat;
  $('ayKaydet').onclick = async () => {
    const btn = $('ayKaydet');
    btn.disabled = true;
    try {
      await api.updateGenelLink(kod, {
        ad: $('ayAd').value,
        birim: $('ayBirim').value,
        baslangic: $('ayBas').value,
        bitis: $('ayBit').value,
        pin: $('ayPin').value,
        aktif: $('ayAktif').checked
      });
      kapat();
      toast('Link ayarları güncellendi');
      await loadGenelLinks();
    } catch (e) {
      alert('Kaydedilemedi: ' + (e && e.message ? e.message : e));
    } finally {
      btn.disabled = false;
    }
  };
}

async function genelLinkSil(kod) {
  const l = (genelLinkler || []).find(x => String(x.kod || x.id) === kod);
  const kisi = l ? Object.keys(l.kisiler || {}).length : 0;
  const mesaj = kisi
    ? `${kisi} kişi bu linke bağlı. Link silinsin mi?\n\nKişilerin kendi talepleri ve linkleri korunur; yalnızca kayıt kapısı kapanır.`
    : 'Bu genel link silinsin mi?';
  if (!confirm(mesaj)) return;
  try {
    await api.deleteGenelLink(kod);
    toast('Genel link silindi');
    await loadGenelLinks();
  } catch (e) {
    alert('Silinemedi: ' + (e && e.message ? e.message : e));
  }
}

async function genelTalepleriYukle() {
  try {
    STATE.genelTalepler = await api.listKayitTalepleri();
    STATE.genelTalepHata = '';
  } catch (e) {
    STATE.genelTalepler = STATE.genelTalepler || [];
    STATE.genelTalepHata = api.firebaseHata(e);
  }
  const b = $('genelTalepBtn');
  if (b) {
    const n = (STATE.genelTalepler || []).length;
    b.textContent = n ? `⏳ Başvurular (${n})` : '⏳ Başvurular';
  }
}

async function openTalepModal() {
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide" style="width:min(900px,96vw);">
      <h3>⏳ Genel Link Başvuruları</h3>
      <p class="hint" style="margin:0;">Onaylanan kişi, seçilen listelerde kendi sütunu ve linkiyle oluşturulur.</p>
      <div class="row" style="margin-top:10px;">
        <button class="btn btn-sm btn-gray" id="talepYenile">↻ Yenile</button>
        <button class="btn btn-sm btn-green" id="talepHepsi" disabled>Tümünü onayla</button>
        <button class="btn btn-sm btn-gray" id="talepKapat" style="margin-left:auto;">Kapat</button>
      </div>
      <div class="modal-table-wrap">
        <table class="modal-table">
          <thead><tr><th>Ad Soyad</th><th>Ünvan</th><th>Branş</th><th>Birim</th><th>Tarih</th><th>İşlem</th></tr></thead>
          <tbody id="talepBody"><tr><td colspan="6">Yükleniyor…</td></tr></tbody>
        </table>
      </div>
      <div class="small-note" id="talepNot" style="margin-top:8px;"></div>
    </div>
  </div>`;

  let acik = true;
  const ciz = () => {
    if (!acik) return;
    const body = $('talepBody');
    if (!body) return;
    if (STATE.genelTalepHata) {
      body.innerHTML = `<tr><td colspan="6">Başvurular okunamadı: ${esc(STATE.genelTalepHata)}</td></tr>`;
      return;
    }
    const list = STATE.genelTalepler || [];
    body.innerHTML = list.length
      ? list.map(t => {
          const link = (genelLinkler || []).find(l => String(l.kod || l.id) === String(t.kod));
          return `<tr>
            <td>${esc(t.ad || '')}<div class="hint" style="font-size:10px;">${esc(link ? (link.ad || t.kod) : t.kod)}</div></td>
            <td>${esc(t.unvan || '')}</td>
            <td>${esc(t.brans || '')}</td>
            <td>${esc(t.birim || '')}</td>
            <td>${esc(fmtTs(t.createdAt))}</td>
            <td style="white-space:nowrap;">
              <button class="btn btn-sm btn-green" data-onay="${esc(t.id)}" title="Onayla ve kişiyi oluştur">✅</button>
              <button class="btn btn-sm btn-red" data-red="${esc(t.id)}" title="Reddet">❌</button>
            </td>
          </tr>`;
        }).join('')
      : '<tr><td colspan="6" style="text-align:center;">Bekleyen başvuru yok</td></tr>';

    const hepsi = $('talepHepsi');
    if (hepsi) hepsi.disabled = !list.length;

    body.querySelectorAll('[data-onay]').forEach(b => { b.onclick = () => onayla(b.dataset.onay); });
    body.querySelectorAll('[data-red]').forEach(b => { b.onclick = () => reddet(b.dataset.red); });

    const not = $('talepNot');
    if (not) not.textContent = list.length ? `${list.length} bekleyen başvuru.` : '';
  };

  const onayla = async (id) => {
    const t = (STATE.genelTalepler || []).find(x => x.id === id);
    if (!t) return;
    try {
      const res = await api.kayitOnayla(t);
      toast(`${res.ad} eklendi · ${res.brans || ''}`);
      STATE.genelTalepler = (STATE.genelTalepler || []).filter(x => x.id !== id);
      ciz();
      await loadGenelLinks();
      if (STATE.activeDonemId) await openDonem(STATE.activeDonemId);
    } catch (e) {
      alert('Onaylanamadı: ' + (e && e.message ? e.message : e));
    }
  };

  const reddet = async (id) => {
    if (!confirm('Bu başvuru reddedilsin mi?')) return;
    try {
      await api.kayitReddet(id);
      STATE.genelTalepler = (STATE.genelTalepler || []).filter(x => x.id !== id);
      toast('Başvuru reddedildi');
      ciz();
      await genelTalepleriYukle();
    } catch (e) {
      alert('Reddedilemedi: ' + (e && e.message ? e.message : e));
    }
  };

  $('talepKapat').onclick = () => { acik = false; root.innerHTML = ''; };
  $('talepYenile').onclick = async () => {
    await genelTalepleriYukle();
    ciz();
  };
  $('talepHepsi').onclick = async () => {
    const list = (STATE.genelTalepler || []).slice();
    if (!list.length) return;
    if (!confirm(`${list.length} başvuru onaylanacak. Devam edilsin mi?`)) return;
    let ok = 0;
    for (const t of list) {
      try {
        await api.kayitOnayla(t);
        ok++;
        STATE.genelTalepler = (STATE.genelTalepler || []).filter(x => x.id !== t.id);
        ciz();
      } catch (e) { /* tek tek atla */ }
    }
    toast(`${ok} kişi eklendi`);
    await loadGenelLinks();
    if (STATE.activeDonemId) await openDonem(STATE.activeDonemId);
  };

  await genelTalepleriYukle();
  ciz();
}

/* ---- Kişiler (bir genel linkin altındaki kişiler) ---- */

async function openKisiModal(kod) {
  const root = $('modalRoot');
  let link = null;
  let acik = true;

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide" style="width:min(960px,96vw);">
      <h3>👥 Kişiler</h3>
      <div class="hint" id="kisiBaslik" style="margin:0 0 8px;"></div>
      <div class="row">
        <input type="text" id="kisiAra" placeholder="🔍 ad / ünvan / branş / birim" style="flex:1;min-width:180px;">
        <label class="btn btn-sm btn-green" style="display:inline-block;" title="Excel/CSV'den topluca kişi ekle">📥 Excel'den Yükle
          <input type="file" id="kisiDosya" accept=".xlsx,.xls,.csv" style="display:none;">
        </label>
        <button class="btn btn-sm btn-gray" id="kisiSablon" title="Örnek Excel şablonunu indir">⬇️ Şablon</button>
        <button class="btn btn-sm btn-gray" id="kisiKapat">Kapat</button>
      </div>
      <div class="small-note" id="kisiYuklemeNot" style="margin-top:6px;"></div>
      <div class="modal-table-wrap">
        <table class="modal-table">
          <thead><tr><th>Ad Soyad</th><th>Ünvan</th><th>Branş</th><th>Birim</th><th>Durum</th><th>İşlem</th></tr></thead>
          <tbody id="kisiBody"><tr><td colspan="6">Yükleniyor…</td></tr></tbody>
        </table>
      </div>
      <div class="small-note" style="margin-top:8px;">Pasifleştirilen kişi portalda görünmez; geçmiş talepleri korunur.</div>
    </div>
  </div>`;

  const ciz = () => {
    if (!acik || !link) return;
    const body = $('kisiBody');
    if (!body) return;
    const q = aramaNormal($('kisiAra').value);
    const map = link.kisiler || {};
    const list = Object.keys(map)
      .map(id => ({ id, ...(map[id] || {}) }))
      .filter(k => !q || aramaNormal(`${k.ad} ${k.unvan} ${k.brans} ${k.birim}`).includes(q))
      .sort((a, b) => TR_COLLATOR.compare(String(a.ad || ''), String(b.ad || '')));

    $('kisiBaslik').textContent = `${link.ad || kod} · ${Object.keys(map).length} kişi` +
      (link.birim ? ` · ${link.birim}` : '');

    body.innerHTML = list.length
      ? list.map(k => `<tr>
          <td style="${k.aktif === false ? 'opacity:.55;' : ''}">${esc(k.ad || '')}</td>
          <td>${esc(k.unvan || '')}</td>
          <td>${esc(k.brans || '')}</td>
          <td>${esc(k.birim || '')}</td>
          <td>${k.aktif === false ? '<span style="color:#b91c1c;">pasif</span>' : 'aktif'}</td>
          <td style="white-space:nowrap;">
            <button class="btn btn-sm btn-gray" data-kcopy="${esc(k.id)}" title="Kişinin linkini kopyala">📋</button>
            <button class="btn btn-sm btn-gray" data-kedit="${esc(k.id)}" title="Düzenle">✏️</button>
            <button class="btn btn-sm btn-gray" data-kdurum="${esc(k.id)}" title="${k.aktif === false ? 'Etkinleştir' : 'Pasifleştir'}">${k.aktif === false ? '▶' : '⏸'}</button>
            <button class="btn btn-sm btn-red" data-kdel="${esc(k.id)}" title="Sil">🗑</button>
          </td>
        </tr>`).join('')
      : '<tr><td colspan="6" style="text-align:center;">Kişi yok</td></tr>';

    body.querySelectorAll('[data-kcopy]').forEach(b => {
      b.onclick = async () => {
        const k = map[b.dataset.kcopy];
        if (!k || !k.token) return toast('Link tanımsız');
        const url = serviceUrl(k.token);
        const ok = await copyText(url);
        toast(ok ? 'Kişi linki kopyalandı' : 'Kopyalanamadı');
      };
    });
    body.querySelectorAll('[data-kedit]').forEach(b => { b.onclick = () => kisiDuzenle(b.dataset.kedit); });
    body.querySelectorAll('[data-kdurum]').forEach(b => {
      b.onclick = async () => {
        const k = map[b.dataset.kdurum];
        if (!k) return;
        try {
          await api.kisiDurumDegistir(kod, k.id || b.dataset.kdurum, k.aktif === false);
          link = await api.getGenelLink(kod);
          toast(k.aktif === false ? 'Kişi etkinleştirildi' : 'Kişi pasifleştirildi');
          ciz();
          await loadGenelLinks();
        } catch (e) {
          alert('Değiştirilemedi: ' + (e && e.message ? e.message : e));
        }
      };
    });
    body.querySelectorAll('[data-kdel]').forEach(b => {
      b.onclick = async () => {
        const k = map[b.dataset.kdel];
        if (!k) return;
        if (!confirm(`${k.ad || 'Kişi'} silinsin mi?\n\nKişinin talepleri de silinir. Pasifleştirmek isterseniz ⏸ kullanın.`)) return;
        try {
          await api.kisiSil(kod, b.dataset.kdel);
          link = await api.getGenelLink(kod);
          toast('Kişi silindi');
          ciz();
          await loadGenelLinks();
          if (STATE.activeDonemId) await openDonem(STATE.activeDonemId);
        } catch (e) {
          alert('Silinemedi: ' + (e && e.message ? e.message : e));
        }
      };
    });
  };

  const kisiDuzenle = async (id) => {
    const map = (link && link.kisiler) || {};
    const k = map[id];
    if (!k) return;
    acik = false;
    const duzenRoot = $('modalRoot');
    duzenRoot.innerHTML = `<div class="modal-backdrop">
      <div class="modal" style="width:min(520px,96vw);">
        <h3>✏️ Kişi Düzenle</h3>
        <label>Ünvan</label><input type="text" id="duUnvan" value="${esc(k.unvan || '')}">
        <label style="margin-top:8px;">Ad Soyad</label><input type="text" id="duAd" value="${esc(k.ad || '')}">
        <label style="margin-top:8px;">Branş</label><input type="text" id="duBrans" value="${esc(k.brans || '')}">
        <label style="margin-top:8px;">Birim</label><input type="text" id="duBirim" value="${esc(k.birim || '')}">
        <div class="actions">
          <button class="btn btn-gray" id="duIptal">İptal</button>
          <button class="btn" id="duKaydet">Kaydet</button>
        </div>
      </div>
    </div>`;
    $('duIptal').onclick = () => { duzenRoot.innerHTML = ''; openKisiModal(kod); };
    $('duKaydet').onclick = async () => {
      const patch = {
        unvan: $('duUnvan').value,
        ad: $('duAd').value,
        brans: $('duBrans').value,
        birim: $('duBirim').value,
        tip: String(k.tip || 'diger')
      };
      if (!String(patch.ad || '').trim()) return toast('Ad soyad boş olamaz');
      try {
        await api.kisiGuncelle(kod, id, patch);
        link = await api.getGenelLink(kod);
        duzenRoot.innerHTML = '';
        toast('Kişi güncellendi');
        await loadGenelLinks();
        if (STATE.activeDonemId) await openDonem(STATE.activeDonemId);
        openKisiModal(kod);
      } catch (e) {
        alert('Kaydedilemedi: ' + (e && e.message ? e.message : e));
      }
    };
  };

  $('kisiKapat').onclick = () => { acik = false; root.innerHTML = ''; };
  $('kisiAra').oninput = ciz;

  // --- Şablon indirme ---
  $('kisiSablon').onclick = async () => {
    if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
    const hazir = await ensureXlsx();
    if (!hazir) return alert('Excel kütüphanesi yüklenemedi.');
    const aoa = [
      ['Ad Soyad', 'Ünvan', 'Tip (dr/diger)', 'Branş', 'Birim'],
      ['Mehmet Ekici', 'Uzm. Dr.', 'dr', 'KARDİYOLOJİ', (link && link.birim) || 'Ameliyathane'],
      ['Ayşe Yılmaz', 'Hemşire', 'diger', 'KARDİYOLOJİ', (link && link.birim) || 'Anjiyo']
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 26 }, { wch: 16 }, { wch: 14 }, { wch: 38 }, { wch: 18 }];

    const aciklama = [
      ['Sütun', 'Açıklama'],
      ['Ad Soyad', 'ÜNVANSIZ yazın (ör. Mehmet Ekici). Ünvan ayrı sütunda.'],
      ['Ünvan', 'Prof. Dr. / Doç. Dr. / Uzm. Dr. / Dr. / Hemşire / Ebe / Sağlık Teknisyeni …'],
      ['Tip (dr/diger)', 'Doktor için "dr", diğer sağlık personeli için "diger".'],
      ['Branş', 'Dönemdeki branş adı (genel linkin branş listesindeki yazımla aynı olmalı).'],
      ['Birim', 'Boş bırakılırsa genel linkteki birim kullanılır.'],
      ['', ''],
      ['Not', 'Aynı ad + branş ikinci kez eklenmez; o satır atlanır.'],
      ['Not', 'Bu sayfa silinebilir; yalnızca "Kişiler" sayfası okunur.']
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(aciklama);
    ws2['!cols'] = [{ wch: 18 }, { wch: 90 }];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Kişiler');
    XLSX.utils.book_append_sheet(wb, ws2, 'Açıklama');
    xlsxKaydet(wb, 'kisi-sablonu.xlsx');
    toast('Şablon indirildi');
  };

  // --- Toplu yükleme ---
  $('kisiDosya').addEventListener('change', async e => {
    const dosya = e.target.files[0];
    if (!dosya) return;
    if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
    const hazir = await ensureXlsx();
    if (!hazir) { e.target.value = ''; return alert('Excel kütüphanesi yüklenemedi.'); }

    const not = $('kisiYuklemeNot');
    if (not) not.textContent = 'Dosya okunuyor…';

    const reader = new FileReader();
    reader.onload = async evt => {
      try {
        const wb = XLSX.read(new Uint8Array(evt.target.result), { type: 'array' });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
        if (!rows.length) { if (not) not.textContent = 'Dosya boş.'; return; }

        const keys = Object.keys(rows[0]);
        const bul = adlar => {
          for (const ad of adlar) {
            const sade = aramaNormal(ad).replace(/\s/g, '');
            const ham = keys.find(k => aramaNormal(k).replace(/\s/g, '') === sade);
            if (ham) return ham;
          }
          return null;
        };
        const kAd = bul(['Ad Soyad', 'AdSoyad', 'Ad', 'İsim']);
        const kUnvan = bul(['Ünvan', 'Unvan', 'Title']);
        const kTip = bul(['Tip', 'Tip (dr/diger)', 'Tür']);
        const kBrans = bul(['Branş', 'Brans', 'Klinik']);
        const kBirim = bul(['Birim', 'Servis', 'Birim / Servis']);
        if (!kAd || !kBrans) throw new Error('"Ad Soyad" ve "Branş" sütunları gerekli');

        const satirlar = rows.map(r => {
          const tipHam = aramaNormal(String(r[kTip] || '')).trim();
          return {
            ad: String(r[kAd] || '').trim(),
            unvan: kUnvan ? String(r[kUnvan] || '').trim() : '',
            tip: /^(dr|doktor|doctor)/.test(tipHam) ? 'dr' : 'diger',
            brans: String(r[kBrans] || '').trim(),
            birim: kBirim ? String(r[kBirim] || '').trim() : ''
          };
        }).filter(x => x.ad || x.brans);

        if (!satirlar.length) throw new Error('Geçerli satır bulunamadı');
        if (not) not.textContent = `${satirlar.length} satır eklenecek…`;

        const res = await api.topluKisiEkle(kod, satirlar, n => {
          if (not) not.textContent = `Ekleniyor… ${n}`;
        });

        if (not) {
          not.textContent = `${res.eklenen} kişi eklendi` +
            (res.atlanan ? ` · ${res.atlanan} atlandı` : '') +
            (res.hatalar.length ? ` (${res.hatalar.slice(0, 3).join('; ')}${res.hatalar.length > 3 ? '…' : ''})` : '');
        }
        toast(`${res.eklenen} kişi eklendi`);
        link = await api.getGenelLink(kod);
        ciz();
        await loadGenelLinks();
        if (STATE.activeDonemId) await openDonem(STATE.activeDonemId);
      } catch (err) {
        if (not) not.textContent = '';
        alert('Yüklenemedi: ' + (err && err.message ? err.message : err));
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsArrayBuffer(dosya);
  });

  try {
    link = await api.getGenelLink(kod);
    if (!link) { root.innerHTML = ''; return toast('Genel link bulunamadı'); }
    ciz();
  } catch (e) {
    root.innerHTML = '';
    alert('Kişiler okunamadı: ' + (e && e.message ? e.message : e));
  }
}

$('genelEkleBtn').onclick = async () => {
  const ad = String($('genelAd').value || '').trim();
  const birim = String($('genelBirim').value || '').trim();
  const baslangic = String($('genelBas').value || '').trim();
  const bitis = String($('genelBit').value || '').trim();
  const pin = String($('genelPin').value || '').trim();
  const donemler = Array.from(document.querySelectorAll('#genelDonemPicker input[type="checkbox"]'))
    .filter(x => x.checked).map(x => x.value);
  if (!ad) return toast('Link adı yazın');
  if (!donemler.length) return toast('En az bir liste işaretleyin');
  if (pin && !/^\d{4,6}$/.test(pin)) return toast('PIN 4-6 haneli sayı olmalı');

  const btn = $('genelEkleBtn');
  btn.disabled = true;
  try {
    const res = await api.createGenelLink({ ad, birim, donemler, baslangic, bitis, pin });
    $('genelAd').value = '';
    $('genelBirim').value = '';
    $('genelPin').value = '';
    await loadGenelLinks();
    const ok = await copyText(genelUrl(res.kod));
    toast(ok ? 'Link oluşturuldu ve kopyalandı' : 'Link oluşturuldu');
  } catch (e) {
    alert('Genel link oluşturulamadı: ' + (e && e.message ? e.message : e));
  } finally {
    btn.disabled = false;
  }
};

$('genelTalepBtn').onclick = () => openTalepModal().catch(e => alert('Başvurular açılamadı: ' + (e && e.message ? e.message : e)));

function renderDonemList() {
  const el = $('donemList');
  $('donemCountBadge').textContent = STATE.donemler.length;

  if (!STATE.donemler.length) {
    el.innerHTML = '<div class="hint">Henüz dönem yok. Yukarıdan oluşturun.</div>';
    return;
  }
  el.innerHTML = STATE.donemler.map(d => `
    <div class="donem-item ${d.id === STATE.activeDonemId ? 'active' : ''}" data-open="${esc(d.id)}">
      <div class="left">
        <div class="ad"><span>${esc(d.ad)}</span>${d.id === STATE.activeDonemId ? '<span class="badge badge-active">AKTİF</span>' : ''}</div>
        <div class="info">${d.materialCount || 0} malzeme · ${(d.branslar || []).length} branş · ${d.serviceCount || 0} servis</div>
        <div class="info">${Number(d.aySure) ? `${Number(d.aySure)} aylık ihale` : '<span style="color:#b45309;">⚠️ ihale süresi tanımsız</span>'}</div>
      </div>
      <button class="btn btn-sm btn-gray ad-edit" data-ayar="${esc(d.id)}"
              title="Dönem adı ve ihale süresini düzenle">✏️</button>
    </div>`).join('');

  el.querySelectorAll('[data-open]').forEach(item => {
    item.onclick = () => openDonem(item.dataset.open);
  });
  el.querySelectorAll('[data-ayar]').forEach(btn => {
    btn.onclick = e => { e.stopPropagation(); donemAyarAc(btn.dataset.ayar); };
  });
}

const AY_IPUCU = 'İhale süresi 1-24 ay arasında olmalı (boş bırakılırsa "tanımsız" kalır)';

// Boş alan → 0 (tanımsız). Geçersiz aralık → hata.
function aySureOku(input) {
  const raw = String(input && input.value != null ? input.value : '').trim();
  if (!raw) return { ok: true, aySure: 0 };
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 1 || n > 24) return { ok: false, aySure: 0 };
  return { ok: true, aySure: n };
}

$('addDonemBtn').onclick = async () => {
  const ad = $('donemAd').value.trim();
  if (!ad) return toast('Dönem adı girin');
  const ay = aySureOku($('donemAy'));
  if (!ay.ok) return toast(AY_IPUCU);
  $('addDonemBtn').disabled = true;
  try {
    const res = await api.createDonem(ad, { aySure: ay.aySure });
    $('donemAd').value = '';
    toast(ay.aySure ? `Dönem oluşturuldu · ${ay.aySure} aylık` : 'Dönem oluşturuldu · ihale süresi tanımsız');
    await loadDonemler();
    await openDonem(res.id);
  } catch (e) {
    alert('Dönem oluşturulamadı: ' + e.message);
  } finally {
    $('addDonemBtn').disabled = false;
  }
};

// Dönem listesindeki ✏️ (aktif olmayan dönem için önce onu açar)
async function donemAyarAc(id) {
  if (!id) return toast('Önce bir dönem açın');
  if (STATE.activeDonemId !== id || !STATE.donem) await openDonem(id);
  if (!STATE.donem) return;
  openDonemAyar();
}

function openDonemAyar() {
  const d = STATE.donem;
  if (!d) return toast('Önce bir dönem açın');
  const root = $('modalRoot');
  const ayVar = Number(d.aySure) || 0;
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal">
      <h3>✏️ Dönem Bilgileri</h3>
      <label for="ayarAd">Dönem adı</label>
      <input type="text" id="ayarAd" value="${esc(d.ad || '')}" style="width:100%; font-size:14px; padding:9px;">
      <label for="ayarAy" style="margin-top:12px;">İhale süresi (ay) — isteğe bağlı</label>
      <input type="number" id="ayarAy" min="1" max="24" step="1" value="${ayVar || ''}"
             placeholder="ör. 4" style="width:100px; font-size:14px; padding:9px;">
      <div class="mat-info" style="margin-top:10px;">
        ${ayVar ? '' : '<b>Bu dönemde süre tanımsız.</b> 2, 4, 6… gibi bir ay sayısı yazıp kaydedin.<br>'}
        Süre, servis portalındaki taahhüt metninde ve tüm çıktılarda görünür.
        Değişiklik bütün servis linklerine yayılır.
      </div>
      <div class="actions">
        <button class="btn btn-gray" id="ayarIptal">İptal</button>
        <button class="btn btn-green" id="ayarKaydet">💾 Kaydet</button>
      </div>
    </div>
  </div>`;

  const kapat = () => { root.innerHTML = ''; };
  $('ayarIptal').onclick = kapat;
  root.querySelector('.modal-backdrop').addEventListener('click', e => {
    if (e.target.classList.contains('modal-backdrop')) kapat();
  });
  $('ayarAy').addEventListener('keydown', e => { if (e.key === 'Enter') $('ayarKaydet').click(); });

  $('ayarKaydet').onclick = async () => {
    const ad = $('ayarAd').value.trim();
    if (!ad) return toast('Dönem adı boş olamaz');
    const ay = aySureOku($('ayarAy'));
    if (!ay.ok) return toast(AY_IPUCU);
    const btn = $('ayarKaydet');
    btn.disabled = true;
    btn.textContent = 'Kaydediliyor…';
    try {
      await api.updateDonem(d.id, { ad, aySure: ay.aySure });
      STATE.donem = { ...STATE.donem, ad, aySure: ay.aySure };
      kapat();
      toast(ay.aySure ? `Dönem güncellendi · ${ay.aySure} aylık` : 'Dönem güncellendi · süre tanımsız');
      await loadDonemler();
      await openDonem(d.id);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = '💾 Kaydet';
      toast('Güncellenemedi: ' + (e && e.message ? e.message : e));
    }
  };
  setTimeout(() => { const el = $('ayarAd'); if (el) { el.focus(); el.select(); } }, 60);
}

{
  const btn = $('donemAyarBtn');
  if (btn) btn.onclick = () => donemAyarAc(STATE.activeDonemId);
}

$('deleteDonemBtn').onclick = async () => {
  if (!STATE.activeDonemId) return;
  if (!confirm('Dönem, malzemeleri, servisleri ve tüm talepleri silinecek. Emin misiniz?')) return;
  try {
    await api.deleteDonem(STATE.activeDonemId);
    STATE.activeDonemId = null;
    STATE.donem = null;
    $('donemPanel').classList.add('hidden');
    $('emptyState').classList.remove('hidden');
    $('svcCountBadge').textContent = '0';
    await loadDonemler();
    toast('Dönem silindi');
  } catch (e) {
    alert('Dönem silinemedi: ' + e.message);
  }
};

async function openDonem(id) {
  STATE.activeDonemId = id;
  STATE.sortKey = '';
  STATE.sortDir = 1;
  STATE.colFilters = {};
  STATE.page = 1;
  STATE.pageSignature = '';

  try {
    const [donem, services] = await Promise.all([
      api.getDonem(id),
      api.listServices(id)
    ]);
    if (!donem) { toast('Dönem bulunamadı'); return; }

    // Malzeme listesi sürüm damgasıyla okunur: değişmediyse tarayıcı
    // önbelleğinden gelir, Firestore'da yüzlerce okuma yapılmaz.
    const [materials, { requests, requestInfo }] = await Promise.all([
      api.listMaterials(id, { updatedAt: donem.malzemeUpdatedAt || donem.updatedAt, migrate: true }),
      api.listDonemRequests(id, services)
    ]);

    STATE.donem = { id, ...donem, materials, services, requests, requestInfo };

    // Sürüm damgası olmayan eski dönemlerde portalların sürümü görmesi için bir kez yay.
    if (!donem.malzemeUpdatedAt && materials.length) {
      api.syncPublicData(id).then(() => {
        STATE.donem.malzemeUpdatedAt = donem.updatedAt || '';
      }).catch(() => {});
    }

    $('emptyState').classList.add('hidden');
    $('donemPanel').classList.remove('hidden');
    $('donemHeaderAd').textContent = donem.ad;
    $('donemHeaderMeta').textContent =
      `${materials.length} malzeme · ${(donem.branslar || []).length} branş · ${services.length} servis · ` +
      (Number(donem.aySure) ? `${Number(donem.aySure)} aylık ihale` : 'ihale süresi tanımsız ✏️');
    $('dataStatus').textContent = materials.length ? `${materials.length} malzeme` : 'Excel yok';

    renderDonemList();
    renderServices();
    renderSvcDonemPicker();
    renderMatrix();
    // Şartname listesi ayrı ekran: dönem açılışında çizilmez (donmayı önler).
    if (!$('sartModal').classList.contains('hidden')) renderSartList({ onbellekten: true });
  } catch (e) {
    alert('Dönem açılamadı: ' + e.message);
  }
}

/* ---------------- Servisler ---------------- */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) { /* güvenli olmayan bağlam */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e2) {
    return false;
  }
}

/* ---- Servis portalı linkleri ---- */

// Linkler her zaman firebase-config.js içindeki PORTAL_BASE_URL adresine göre üretilir
// (Cloudflare Pages'te yayınlanan site). Değer boşsa sayfanın açıldığı adres kullanılır.
//   https://site              → https://site/s/<token>
//   https://site/s/           → https://site/s/<token>
//   https://.../exec?token=   → https://.../exec?token=<token>
//   https://.../?s={token}    → {token} yerine kod yazılır
function serviceUrl(token) {
  const t = encodeURIComponent(String(token || ''));
  const base = String(PORTAL_BASE_URL || '').trim();
  if (!base) return `${location.origin}/s/${t}`;
  if (/\{token\}/i.test(base)) return base.replace(/\{token\}/gi, t);
  if (/[?&](?:token|s)=[^&]*$/i.test(base)) {
    return base.replace(/([?&](?:token|s)=)[^&]*$/i, (m, p1) => p1 + t);
  }
  if (/[?&]$/.test(base)) return `${base}token=${t}`;
  if (/\/s\/?$/i.test(base)) return `${base.replace(/\/+$/, '')}/${t}`;
  return `${base.replace(/\/+$/, '')}/s/${t}`;
}

function renderServices() {
  const el = $('svcList');
  const ayrik = api.kisileriAyir(STATE.donem && STATE.donem.services);
  const servisler = ayrik.servisler;
  const kisiSayisi = ayrik.kisiler.length;
  $('svcCountBadge').textContent = servisler.length;

  if (!servisler.length) {
    el.innerHTML = '<div class="hint">Henüz servis yok.</div>' +
      (kisiSayisi ? `<div class="small-note" style="margin-top:6px;">👥 ${kisiSayisi} kişi genel linkten eklendi — Kişiler 4. bölümden yönetilir.</div>` : '');
    return;
  }

  el.innerHTML = servisler.map(s => {
    const url = serviceUrl(s.token);
    const nm = String(s.name || '').trim();
    const listeler = (Array.isArray(s.listeler) && s.listeler.length) ? s.listeler : [STATE.activeDonemId];
    const adlar = listeler.map(id => {
      const d = (STATE.donemler || []).find(x => x.id === id);
      return d ? String(d.ad || id) : String(id);
    });
    const sure = sureEtiketi({ baslangic: s.baslangic, bitis: s.bitis });
    const sureBaslik = s.bitis
      ? `Bitiş: ${fmtTs(s.bitis)}${s.baslangic ? ' · Başlangıç: ' + fmtTs(s.baslangic) : ''}`
      : 'Süre sınırı yok';
    return `<div class="svc-list-item">
      <span class="name">${nm ? esc(nm) : '<i style="color:#b91c1c;">(adı boş)</i>'}</span>
      <span class="genel-sure ${sure.sinif}" title="${esc(sureBaslik)}">${esc(sure.metin)}</span>
      <span class="br"></span>
      <span class="lists ${listeler.length > 1 ? '' : 'tek'}" title="${esc(adlar.join(' · '))}">📚 ${listeler.length} liste</span>
      <span class="url" title="${esc(url)}">${esc(url)}</span>
      <button class="btn btn-sm btn-gray" data-rename="${esc(s.id)}" title="Adı düzenle">✏️</button>
      <button class="btn btn-sm btn-gray" data-ayar="${esc(s.id)}" title="Servis ayarları: listeler + talep tarih aralığı">⚙️</button>
      <button class="btn btn-sm btn-gray" data-copy="${esc(url)}" title="Linki kopyala">📋</button>
      <button class="btn btn-sm btn-red" data-del="${esc(s.id)}" title="Servisi sil">🗑</button>
    </div>`;
  }).join('');

  el.querySelectorAll('[data-rename]').forEach(b => {
    b.onclick = () => servisAdiDuzenle(b.dataset.rename);
  });

  el.querySelectorAll('[data-ayar]').forEach(b => {
    b.onclick = () => servisAyarlariDuzenle(b.dataset.ayar);
  });

  el.querySelectorAll('[data-copy]').forEach(b => {
    b.onclick = async () => {
      const ok = await copyText(b.dataset.copy);
      if (ok) { toast('Link kopyalandı'); return; }
      b.closest('.svc-list-item').classList.add('expanded');
      toast('Kopyalanamadı — linki elle kopyalayın');
    };
  });

  el.querySelectorAll('[data-del]').forEach(b => {
    b.onclick = () => servisSil(b.dataset.del);
  });

  el.querySelectorAll('.svc-list-item').forEach(item => {
    const nm = item.querySelector('.name');
    if (!nm) return;
    nm.title = 'Linki görmek için tıkla';
    nm.onclick = () => item.classList.toggle('expanded');
  });

  if (kisiSayisi) {
    el.insertAdjacentHTML('beforeend',
      `<div class="small-note" style="margin-top:6px;">👥 ${kisiSayisi} kişi genel linkten eklendi — 4. bölümden yönetilir.</div>`);
  }
}

async function servisAdiDuzenle(serviceId) {
  const svc = (STATE.donem.services || []).find(s => s.id === serviceId);
  const root = $('modalRoot');
  const mevcut = svc ? String(svc.name || '') : '';

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal">
      <h3>✏️ Servis Adını Düzenle</h3>
      <label for="svcRenameInput">Servis adı</label>
      <input type="text" id="svcRenameInput" value="${esc(mevcut)}" placeholder="ör. Ameliyathane">
      <div class="actions">
        <button class="btn btn-gray" id="svcRenameCancel">İptal</button>
        <button class="btn" id="svcRenameSave">Kaydet</button>
      </div>
    </div>
  </div>`;

  const input = $('svcRenameInput');
  const kapat = () => { root.innerHTML = ''; };

  $('svcRenameCancel').onclick = kapat;

  const kaydet = async () => {
    const ad = input.value.trim();
    if (!ad) { toast('Ad boş olamaz'); input.focus(); return; }
    $('svcRenameSave').disabled = true;
    try {
      await api.renameService(STATE.activeDonemId, serviceId, ad);
      kapat();
      toast('Servis adı güncellendi');
      await openDonem(STATE.activeDonemId);
    } catch (e) {
      $('svcRenameSave').disabled = false;
      alert('Hata: ' + e.message);
    }
  };

  $('svcRenameSave').onclick = kaydet;
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') kaydet();
    if (e.key === 'Escape') kapat();
  });
  setTimeout(() => { input.focus(); input.select(); }, 40);
}

async function servisSil(serviceId) {
  const svc = (STATE.donem.services || []).find(s => s.id === serviceId);
  const listeler = (svc && Array.isArray(svc.listeler) && svc.listeler.length) ? svc.listeler : [STATE.activeDonemId];
  const mesaj = listeler.length > 1
    ? 'Servis bu listeden çıkarılacak ve bu listedeki talepleri silinecek.\n' +
      `Link diğer ${listeler.length - 1} listede geçerli kalmaya devam edecek. Emin misiniz?`
    : 'Servis ve bu servise ait tüm talepler silinecek (link geçersiz olacak). Emin misiniz?';
  if (!confirm(mesaj)) return;
  try {
    await api.deleteService(STATE.activeDonemId, serviceId);
    toast(listeler.length > 1 ? 'Servis bu listeden çıkarıldı' : 'Servis silindi');
    await openDonem(STATE.activeDonemId);
    await loadDonemler();
  } catch (e) {
    alert('Servis silinemedi: ' + e.message);
  }
}

// Servis ayarları: linkin gördüğü listeler + talebin geçerli olduğu tarih aralığı.
// Link (token) değişmez; yalnızca kapsamı ve süresi güncellenir.
async function servisAyarlariDuzenle(serviceId) {
  const svc = (STATE.donem.services || []).find(s => s.id === serviceId);
  if (!svc) return;
  const root = $('modalRoot');
  const sure = sureEtiketi({ baslangic: svc.baslangic, bitis: svc.bitis });

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide">
      <h3>⚙️ Servis Ayarları · ${esc(String(svc.name || 'Servis'))}</h3>
      <span class="genel-sure ${sure.sinif}" style="display:inline-block;margin-bottom:10px;">${esc(sure.metin)}</span>

      <div class="ayar-bolum">
        <div class="ayar-baslik">📚 Geçerli olduğu listeler</div>
        <p class="hint" style="margin:0 0 6px;">Aynı link seçilen tüm listelerde geçerli olur. Servis, linki açıp giriş yaptıktan sonra listeyi kendisi seçer; her liste için ayrı link gerekmez.</p>
        <div class="svc-donem-modal" id="svcListeModal"><div class="hint">Yükleniyor…</div></div>
      </div>

      <div class="ayar-bolum">
        <div class="ayar-baslik">⏳ Talep tarih aralığı</div>
        <div class="row" style="margin-top:2px;">
          <label class="mini" for="aySvcBas">Başlangıç</label>
          <input type="datetime-local" id="aySvcBas" value="${esc(dtYerel(svc.baslangic))}" style="flex:1; min-width:0;">
        </div>
        <div class="row" style="margin-top:6px;">
          <label class="mini" for="aySvcBit">Bitiş</label>
          <input type="datetime-local" id="aySvcBit" value="${esc(dtYerel(svc.bitis))}" style="flex:1; min-width:0;">
        </div>
        <p class="hint" style="margin:8px 0 0;">Boş bırakılan alan sınır koymaz. Bitiş geçince servis <b>yeni istek ekleyemez</b>;
          mevcut isteklerini görüntüleyip yazdırabilir. Bu kural sunucuda da denetlenir.</p>
        <div class="row" style="margin-top:8px; gap:6px;">
          <button class="btn btn-sm btn-gray" data-hizli="7">+7 gün</button>
          <button class="btn btn-sm btn-gray" data-hizli="15">+15 gün</button>
          <button class="btn btn-sm btn-gray" data-hizli="30">+30 gün</button>
          <button class="btn btn-sm btn-gray" data-hizli="bitis-yok">Bitişi kaldır</button>
        </div>
      </div>

      <div class="actions">
        <button class="btn btn-gray" id="svcListeIptal">İptal</button>
        <button class="btn" id="svcListeKaydet" disabled>Kaydet</button>
      </div>
    </div>
  </div>`;

  const kapat = () => { root.innerHTML = ''; };
  $('svcListeIptal').onclick = kapat;

  // Hızlı süre düğmeleri: bitişi şimdiden (veya mevcut bitişten) ileri taşır.
  root.querySelectorAll('[data-hizli]').forEach(b => {
    b.onclick = () => {
      const bit = $('aySvcBit');
      if (!bit) return;
      if (b.dataset.hizli === 'bitis-yok') { bit.value = ''; return; }
      const gun = Number(b.dataset.hizli) || 0;
      const temel = bit.value ? new Date(bit.value) : new Date();
      const t = new Date((isNaN(temel.getTime()) ? Date.now() : temel.getTime()) + gun * 86400000);
      bit.value = dtYerel(t);
    };
  });

  let mevcut = [];
  try {
    const pub = await api.getPublicData(svc.token);
    mevcut = api.hubUyeler(pub).map(u => u.donemId);
    // Belge güncel tarihleri taşır (panel kopyası eski olabilir).
    const bas = document.getElementById('aySvcBas');
    const bit = document.getElementById('aySvcBit');
    if (bas && pub) bas.value = api.dtYerelDeger(pub.istekBaslangic);
    if (bit && pub) bit.value = api.dtYerelDeger(pub.istekBitis);
  } catch (e) {
    mevcut = Array.isArray(svc.listeler) ? svc.listeler.slice() : [STATE.activeDonemId];
  }
  if (!mevcut.length) mevcut = [STATE.activeDonemId];

  const box = $('svcListeModal');
  if (!box) return; // modal kapatıldı
  box.innerHTML = (STATE.donemler || []).map(d => `<label>
      <input type="checkbox" value="${esc(d.id)}"${mevcut.includes(d.id) ? ' checked' : ''}>
      <span>${esc(d.ad || d.id)}</span>
      ${d.id === STATE.activeDonemId ? '<span class="hint">· açık liste</span>' : ''}
    </label>`).join('');

  $('svcListeKaydet').disabled = false;
  $('svcListeKaydet').onclick = async () => {
    const btn = $('svcListeKaydet');
    const ids = Array.from(box.querySelectorAll('input:checked')).map(x => x.value);
    if (!ids.length) return toast('En az bir liste seçin');
    btn.disabled = true;
    try {
      await api.setServiceDonemler(svc.token, ids);
      await api.setServiceSure(svc.token, {
        baslangic: $('aySvcBas').value,
        bitis: $('aySvcBit').value
      });
      kapat();
      toast('Servis ayarları güncellendi');
      await loadDonemler();
      await openDonem(STATE.activeDonemId);
    } catch (e) {
      btn.disabled = false;
      alert('Güncellenemedi: ' + e.message);
    }
  };
}

$('addSvcBtn').onclick = async () => {
  const name = $('svcName').value.trim();
  if (!name) return toast('Servis adı girin');
  if (!STATE.activeDonemId) return toast('Önce soldan bir dönem açın');
  const listeler = seciliListeler();
  if (!listeler.length) return toast('En az bir liste işaretleyin');
  const baslangic = String($('svcBas').value || '').trim();
  const bitis = String($('svcBit').value || '').trim();
  if (baslangic && bitis && new Date(bitis) <= new Date(baslangic)) {
    return toast('Bitiş zamanı başlangıçtan sonra olmalı');
  }
  $('addSvcBtn').disabled = true;
  try {
    await api.addService(STATE.activeDonemId, name, listeler, { baslangic, bitis });
    $('svcName').value = '';
    $('svcBas').value = '';
    $('svcBit').value = '';
    toast(listeler.length > 1
      ? `Servis eklendi · tek link ${listeler.length} listede geçerli`
      : 'Servis eklendi');
    await openDonem(STATE.activeDonemId);
    await loadDonemler();
  } catch (e) {
    alert('Servis eklenemedi: ' + e.message);
  } finally {
    $('addSvcBtn').disabled = false;
  }
};

/* ---------------- Ana tablo: sıralama / filtre / Excel ---------------- */

function cellRaw(m, sid) {
  const v = STATE.donem.requests[m.key] ? STATE.donem.requests[m.key][sid] : undefined;
  return v === undefined || v === null || v === '' ? 0 : Number(v) || 0;
}

function colValue(row, key) {
  if (key === 'sutKodu') return row.m.sutKodu || '';
  if (key === 'tasinirKodu') return row.m.tasinirKodu || '';
  if (key === 'tanim') return row.m.tanim || '';
  if (key === 'smtKodu') return row.m.smtKodu || '';
  if (key === 'total') return row.total;
  if (key.startsWith('svc:')) return row.vals[key.slice(4)] || 0;
  return '';
}

function isNumericKey(key) {
  return key === 'total' || key.startsWith('svc:');
}

function passesFilters(row) {
  const f = STATE.colFilters;
  const checks = {
    sutKodu: String(row.m.sutKodu || '').trim(),
    tasinirKodu: String(row.m.tasinirKodu || '').trim(),
    tanim: String(row.m.tanim || '').trim(),
    smtKodu: String(row.m.smtKodu || '').trim(),
    total: row.total
  };
  for (const k in f) {
    const val = f[k];
    if (!val) continue;
    let filled;
    if (k.startsWith('svc:')) filled = (row.vals[k.slice(4)] || 0) > 0;
    else if (k === 'total') filled = (checks.total || 0) > 0;
    else filled = String(checks[k] || '').trim() !== '';
    if (val === 'filled' && !filled) return false;
    if (val === 'empty' && filled) return false;
  }
  return true;
}

function filterSelectHTML(key) {
  const cur = STATE.colFilters[key] || '';
  const opt = (v, t) => `<option value="${v}"${cur === v ? ' selected' : ''}>${t}</option>`;
  return `<select data-colfilter="${esc(key)}">${opt('', 'Tümü')}${opt('filled', 'Dolu')}${opt('empty', 'Boş')}</select>`;
}

function sortIndicator(key) {
  if (STATE.sortKey !== key) return '';
  return STATE.sortDir === 1 ? '▲' : '▼';
}

function thSort(key, label, extra) {
  return `<th class="sortable" data-sort="${esc(key)}" style="${extra || ''}">${label} <span class="sort-ind">${sortIndicator(key)}</span></th>`;
}

// Sütun genişlikleri: TOPLAM sabit ve sağda kalır, kalan alan Malzeme Tanımı'na
// verilir. ÖNEMLİ: servis/kişi sayısı arttıkça sütunlar KÜÇÜLTÜLMEZ; önemli
// sütunlar (Tanım, Taşınır Kodu) okunabilir genişlikte kalır ve tablo yatay
// kaydırılır. Böylece 10 kişi eklendiğinde malzeme adı 200 px'e sıkışmaz.
const COL_W = {
  sut: 88, tasinir: 112, smt: 84, sart: 72, total: 96,
  svcMin: 84, svcMax: 148, tanimMin: 340, tanimMax: 780
};

// Ölçülen maliyet: bu fonksiyon her çağrıldığında tablo yeniden dizilir
// (200 satırda ~32 ms, yavaş bilgisayarda kat kat fazlası). Bu yüzden sonuç
// değişmediyse DOM'a hiç dokunulmaz ve çağrılar kareye göre birleştirilir.
let _colImza = '';

function applyColWidths(svcCount) {
  const cols = $('mainCols'), wrap = $('tableWrap'), table = $('mainTable');
  if (!cols || !wrap || !table) return;

  const avail = wrap.clientWidth;
  if (avail < 240) return; // panel gizli/animasyon sırasında ölçüm yapma

  const fixed = COL_W.sut + COL_W.tasinir + COL_W.smt + COL_W.sart + COL_W.total;
  const spare = Math.max(0, avail - fixed);

  // Öncelik sırası: önce Malzeme Tanımı okunabilir olsun, sonra servis adları,
  // artan yine Tanım'a. Servis sayısı arttıkça hiçbir sütun bunların altına
  // inmez; sığmayan kısım yatay kaydırmaya bırakılır.
  let tanimW = COL_W.tanimMin;
  let svcW = svcCount > 0 ? COL_W.svcMin : 0;
  let kalan = spare - (tanimW + svcW * svcCount);

  if (kalan > 0) {
    // 1) Tanım → okunaklı hedef (420 px)
    const adim1 = Math.min(kalan, 420 - tanimW);
    tanimW += adim1;
    kalan -= adim1;
  }
  if (kalan > 0 && svcCount > 0) {
    // 2) Servisler → isim sığsın (120 px)
    const adim2 = Math.min(Math.floor(kalan / svcCount), 120 - svcW);
    if (adim2 > 0) { svcW += adim2; kalan -= adim2 * svcCount; }
  }
  if (kalan > 0) {
    // 3) Artan → Tanım (en fazla 780 px)
    const adim3 = Math.min(kalan, COL_W.tanimMax - tanimW);
    tanimW += adim3;
    kalan -= adim3;
  }
  if (kalan > 0 && svcCount > 0) {
    // 4) Tanım sınıra ulaştıysa artan servislere (en fazla 148 px)
    const adim4 = Math.min(Math.floor(kalan / svcCount), COL_W.svcMax - svcW);
    if (adim4 > 0) svcW += adim4;
  }

  const widths = [COL_W.sut, COL_W.tasinir, tanimW, COL_W.smt, COL_W.sart];
  for (let i = 0; i < svcCount; i++) widths.push(svcW);
  widths.push(COL_W.total);

  // Sığmayan kısmı gizlemek yerine yatay kaydırma çubuğu görünür.
  const yuvarlak = widths.map(w => Math.round(w));
  const toplam = yuvarlak.reduce((a, b) => a + b, 0);
  wrap.classList.toggle('yatay-kaydirma', toplam > avail + 1);

  const imza = svcCount + '|' + avail + '|' + yuvarlak.join(',');
  if (imza === _colImza) return; // sonuç aynı: reflow tetiklemeye gerek yok
  _colImza = imza;

  cols.innerHTML = yuvarlak.map(w => `<col style="width:${w}px">`).join('');
  table.style.minWidth = toplam + 'px';
}

// Aynı karede birden çok tetikleme olursa: imza koruması sayesinde ikinci
// çağrı DOM'a dokunmaz (yalnızca birkaç aritmetik işlem). Bu yüzden doğrudan
// çağrılır — requestAnimationFrame ile ertelemek, sekme arka plandayken hiç
// çalışmadığı için tabloyu eski genişliklerde bırakabiliyordu.
function colWidthsGuncelle(svcCount) {
  applyColWidths(svcCount);
}

// Panel genişliği değişince (menü gizleme, pencere boyutu, zoom) yeniden hesapla
let _wrapObserver = null;
let _sonWrapG = 0;
function observeTableWrap() {
  const wrap = $('tableWrap');
  if (!wrap || typeof ResizeObserver === 'undefined' || _wrapObserver) return;
  _wrapObserver = new ResizeObserver(entries => {
    if (!STATE.donem) return;
    // Yalnızca GENİŞLİK değişimi sütunları etkiler. Yükseklik değişimi
    // (kaydırma çubuğu belirmesi gibi) tam tablo reflow'una yol açmasın.
    // Ölçü olarak clientWidth kullanılır: sütunlar da buna göre hesaplanıyor.
    const g = Math.round(wrap.clientWidth);
    if (g < 240) return;
    if (g === _sonWrapG) return;
    _sonWrapG = g;
    colWidthsGuncelle(gorunumKolonlari().length);
  });
  _wrapObserver.observe(wrap);
}

observeTableWrap();

let _rsz = null;
window.addEventListener('resize', () => {
  clearTimeout(_rsz);
  _rsz = setTimeout(() => {
    if (STATE.donem) colWidthsGuncelle(gorunumKolonlari().length);
  }, 150);
});

// Tablo hücrelerinde binlerce kez çağrıldığı için toLocaleString yerine
// doğrudan ISO metninden biçimlendirir (ölçülen fark: ~800 ms).
function tsKisa(v) {
  const s = String(v || '');
  if (!(s.length >= 16 && s[4] === '-' && s[10] === 'T')) return s;
  // Sunucu saatleri UTC (…Z) gelir; tabloda yerel saat gösterilir.
  if (s.endsWith('Z') || /[+-]\d{2}:?\d{2}$/.test(s)) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      const yerel = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString();
      return `${yerel.slice(8, 10)}.${yerel.slice(5, 7)}.${yerel.slice(0, 4)} ${yerel.slice(11, 16)}`;
    }
  }
  return `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 16)}`;
}

function toplamSatiriHTML(svcCols, totals, grand) {
  const cells = svcCols
    .map(s => `<td style="text-align:center;">${totals[s.id] ? fmt(totals[s.id]) : ''}</td>`)
    .join('');
  return `<tr class="total-row"><td colspan="5" style="text-align:right;">TOPLAM →</td>${cells}<td>${grand ? fmt(grand) : ''}</td></tr>`;
}

function renderPager(toplam, sayfa, sayfaSayisi) {
  const el = $('mainPager');
  if (!el) return;
  if (!toplam) { el.innerHTML = ''; return; }

  const secenek = PAGE_SIZES
    .map(n => `<option value="${n}"${n === STATE.pageSize ? ' selected' : ''}>${n ? n + ' / sayfa' : 'Tümü'}</option>`)
    .join('');

  el.innerHTML = `
    <button class="btn btn-sm btn-gray" data-page="1" ${sayfa <= 1 ? 'disabled' : ''} title="İlk sayfa">«</button>
    <button class="btn btn-sm btn-gray" data-page="${sayfa - 1}" ${sayfa <= 1 ? 'disabled' : ''} title="Önceki sayfa">‹</button>
    <span class="pager-info">${toplam} satır · Sayfa ${sayfa} / ${sayfaSayisi}</span>
    <button class="btn btn-sm btn-gray" data-page="${sayfa + 1}" ${sayfa >= sayfaSayisi ? 'disabled' : ''} title="Sonraki sayfa">›</button>
    <button class="btn btn-sm btn-gray" data-page="${sayfaSayisi}" ${sayfa >= sayfaSayisi ? 'disabled' : ''} title="Son sayfa">»</button>
    <select id="pageSize" title="Sayfa başına satır">${secenek}</select>`;

  el.querySelectorAll('[data-page]').forEach(b => {
    b.onclick = () => {
      const p = Number(b.dataset.page) || 1;
      if (p === STATE.page) return;
      STATE.page = p;
      renderMatrix();
      const wrap = $('tableWrap');
      if (wrap) wrap.scrollTop = 0;
    };
  });

  const sel = $('pageSize');
  if (sel) {
    sel.onchange = () => {
      STATE.pageSize = Number(sel.value) || 0;
      STATE.page = 1;
      renderMatrix();
    };
  }
}

/* ---------------- Görünüm (servis / branş / kişi) ---------------- */
// Opsiyonel: yalnızca ayarlardan açılırsa görünür. Varsayılan "servis".
const GORUNUM_KEY = 'dmo.gorunum.aktif';

function gorunumSeciciyiUygula() {
  const sel = $('gorunumSel');
  if (!sel) return;
  const aktif = STATE.gorunumAktif;
  sel.classList.toggle('hidden', !aktif);
  sel.value = STATE.gorunum || 'servis';
  if (!aktif) STATE.gorunum = 'servis';
  const btn = $('gorunumBtn');
  if (btn) btn.style.background = aktif ? 'var(--brand-soft)' : '';
}

function initGorunum() {
  let aktif = false;
  try { aktif = localStorage.getItem(GORUNUM_KEY) === '1'; } catch (e) { aktif = false; }
  STATE.gorunumAktif = aktif;
  STATE.gorunum = 'servis';
  gorunumSeciciyiUygula();

  const btn = $('gorunumBtn');
  if (btn) {
    btn.onclick = () => {
      STATE.gorunumAktif = !STATE.gorunumAktif;
      try { localStorage.setItem(GORUNUM_KEY, STATE.gorunumAktif ? '1' : '0'); } catch (e) { /* yoksay */ }
      if (!STATE.gorunumAktif) STATE.gorunum = 'servis';
      gorunumSeciciyiUygula();
      if (STATE.donem) renderMatrix();
      toast(STATE.gorunumAktif ? 'Görünüm seçici açıldı' : 'Görünüm seçici kapatıldı');
    };
  }

  const sel = $('gorunumSel');
  if (sel) {
    sel.onchange = () => {
      STATE.gorunum = sel.value;
      if (STATE.donem) renderMatrix();
      const brans = STATE.gorunum === 'brans';
      toast(brans ? 'Branş görünümü: hücreler salt-okunur' : `Görünüm: ${sel.options[sel.selectedIndex].text}`);
    };
  }
}

function gorunumKolonlari() {
  const list = STATE.donem.services || [];
  const gorunum = STATE.gorunum || 'servis';

  if (gorunum === 'kisi') {
    return list.filter(s => s.tip === 'kisi')
      .map(s => ({ id: s.id, name: String(s.name || '').trim() || '(adsız)', uyeIds: [s.id], kisi: true }));
  }

  if (gorunum === 'brans') {
    const kisiler = list.filter(s => s.tip === 'kisi');
    const servisler = list.filter(s => s.tip !== 'kisi');
    const map = new Map();
    for (const k of kisiler) {
      const b = String((k.kisi && k.kisi.brans) || '').trim() || '(branş yok)';
      if (!map.has(b)) map.set(b, { id: 'br' + map.size, name: b, uyeIds: [], brans: true });
      map.get(b).uyeIds.push(k.id);
    }
    const cols = Array.from(map.values()).sort((a, b) => TR_COLLATOR.compare(a.name, b.name));
    if (servisler.length) {
      cols.push({ id: 'brservis', name: 'Servisler', uyeIds: servisler.map(s => s.id), brans: true });
    }
    return cols;
  }

  return list.map(s => ({
    id: s.id,
    name: String(s.name || '').trim() || '(adsız)',
    uyeIds: [s.id],
    kisi: s.tip === 'kisi'
  }));
}

function kolTh(kol) {
  const key = 'svc:' + kol.id;
  const ipucu = kol.brans
    ? `${kol.name} · ${kol.uyeIds.length} kayıt toplamı`
    : (kol.kisi ? `${kol.name} (kişi)` : kol.name);
  return `<th class="sortable" data-sort="${esc(key)}" title="${esc(ipucu)}" style="text-align:center;">` +
    `${kol.kisi ? '👤 ' : ''}${esc(kol.name)} <span class="sort-ind">${sortIndicator(key)}</span></th>`;
}

function toplamlariYenile() {
  if (!STATE.donem) return;
  const rows = (STATE.lastRender && STATE.lastRender.rows) || [];
  const svcCols = (STATE.lastRender && STATE.lastRender.svcCols) || STATE.donem.services;
  let grand = 0;
  const totals = {};
  for (const row of rows) {
    grand += row.total || 0;
    for (const s of svcCols) totals[s.id] = (totals[s.id] || 0) + (row.vals[s.id] || 0);
  }
  $('mainTfoot').innerHTML = toplamSatiriHTML(svcCols, totals, grand);
  STATE.lastRender.grand = grand;
  $('grandBadge').textContent = 'Toplam: ' + fmt(grand);
}

function renderMatrix() {
  if (!STATE.donem) return;
  const thead = $('mainThead'), tbody = $('mainTbody'), tfoot = $('mainTfoot');
  const filter = $('mainFilter').value;
  const kolonlar = gorunumKolonlari();
  const infoAll = STATE.donem.requestInfo || {};

  thead.innerHTML = `<tr>
    ${thSort('sutKodu', 'SutKodu')}
    ${thSort('tasinirKodu', 'Taşınır Kodu')}
    ${thSort('tanim', 'Malzeme Tanımı')}
    ${thSort('smtKodu', 'SMT Kodu')}
    <th style="text-align:center;">Şartname</th>
    ${kolonlar.map(kolTh).join('')}
    ${thSort('total', 'TOPLAM', 'text-align:center;')}
  </tr>
  <tr class="filter-row">
    <th>${filterSelectHTML('sutKodu')}</th>
    <th>${filterSelectHTML('tasinirKodu')}</th>
    <th>${filterSelectHTML('tanim')}</th>
    <th>${filterSelectHTML('smtKodu')}</th>
    <th style="text-align:center;">—</th>
    ${kolonlar.map(k => `<th>${filterSelectHTML('svc:' + k.id)}</th>`).join('')}
    <th>${filterSelectHTML('total')}</th>
  </tr>`;

  applyColWidths(kolonlar.length);

  // 1) Satırları hazırla
  const rows = [];
  const q = aramaNormal(filter);   // sorgu bir kez sadeleştirilir
  for (const m of STATE.donem.materials) {
    // Arama metni malzeme yüklenirken bir kez hazırlanır (bkz. data.js listMaterials).
    const searchStr = m.arama !== undefined
      ? m.arama
      : aramaNormal(`${m.tanim || ''} ${m.sutKodu || ''} ${m.tasinirKodu || ''} ${m.smtKodu || ''}`);
    if (q && !searchStr.includes(q)) continue;

    const vals = {};
    let total = 0;
    for (const kol of kolonlar) {
      let v = 0;
      for (const sid of kol.uyeIds) v += cellRaw(m, sid);
      vals[kol.id] = v;
      total += v;
    }
    rows.push({ m, vals, total, info: infoAll[m.key] || {} });
  }

  const beforeColFilter = rows.length;
  const visible = rows.filter(passesFilters);

  // 2) Sıralama
  if (STATE.sortKey) {
    const key = STATE.sortKey, dir = STATE.sortDir;
    visible.sort((a, b) => {
      if (isNumericKey(key)) {
        const av = colValue(a, key), bv = colValue(b, key);
        return (av - bv) * dir || TR_COLLATOR.compare(String(a.m.tanim || ''), String(b.m.tanim || ''));
      }
      const av = String(colValue(a, key) || ''), bv = String(colValue(b, key) || '');
      return TR_COLLATOR.compare(av, bv) * dir;
    });
  }

  // 3) Sayfa dilimi (filtre/sıralama değişince ilk sayfaya dön)
  const imza = [filter, JSON.stringify(STATE.colFilters), STATE.sortKey, STATE.sortDir, STATE.pageSize, STATE.gorunum].join('|');
  if (STATE.pageSignature !== imza) { STATE.pageSignature = imza; STATE.page = 1; }

  const boyut = STATE.pageSize > 0 ? STATE.pageSize : Math.max(1, visible.length);
  const sayfaSayisi = Math.max(1, Math.ceil(visible.length / boyut));
  const sayfa = Math.min(Math.max(1, STATE.page || 1), sayfaSayisi);
  STATE.page = sayfa;
  const bas = (sayfa - 1) * boyut;
  const sayfaSatirlari = visible.slice(bas, bas + boyut);

  // 4) Gövde (yalnızca aktif sayfa)
  // Branş görünümü birden çok kişiyi toplar; hücre düzenlemeye kapalıdır.
  let html = '';
  for (const row of sayfaSatirlari) {
    const m = row.m;
    let cells = '';
    for (const kol of kolonlar) {
      const v = row.vals[kol.id];
      if (kol.brans) {
        cells += `<td style="text-align:center;color:#475569;" title="${esc(kol.name)} · ${kol.uyeIds.length} kayıt">
          ${v ? fmt(v) : ''}</td>`;
        continue;
      }
      const sid = kol.uyeIds[0];
      const rec = row.info[sid];
      const ts = rec && rec.tarih ? tsKisa(rec.tarih) : '';
      const tsEsc = ts ? esc(ts) : '';
      // Yönetici işareti: bu hücreyi servis değil yönetici belirledi.
      // Servis kendi miktarını girince işaret kendiliğinden kalkar.
      const yonetici = !!(rec && rec.y);
      const eskiDeger = yonetici && rec.e !== null && rec.e !== undefined ? fmt(rec.e) : '';
      // Eski değer kaydedilmemiş eski kayıtlarda yalnızca işaret + saat gösterilir.
      const degisim = yonetici && eskiDeger ? `${eskiDeger} → ${fmt(v || 0)}` : '';
      const ipucu = [
        tsEsc ? 'Son kayıt: ' + tsEsc : '',
        yonetici ? `Yönetici belirledi${eskiDeger ? `: ${eskiDeger} → ${fmt(v || 0)}` : ''} (servis değiştirirse işaret kalkar)` : ''
      ].filter(Boolean).join(' · ');
      const etiket = yonetici
        ? (degisim ? `👤 ${degisim}${tsEsc ? ` · ${tsEsc}` : ''}` : (tsEsc ? `👤🕒 ${tsEsc}` : '👤'))
        : (tsEsc ? `🕒 ${tsEsc}` : '');
      cells += `<td class="hucre${yonetici ? ' yonetici' : ''}" style="text-align:center;">
        <input type="number" min="0" class="amount-input" data-key="${esc(m.key)}" data-col="${esc(kol.id)}" value="${v || ''}" title="${esc(ipucu)}">
        ${etiket ? `<div class="cell-ts" title="${esc(ipucu)}">${esc(etiket)}</div>` : ''}
      </td>`;
    }
    const sartBtn = m.smtKodu
      ? `<button class="btn btn-sm btn-orange" data-sart="${esc(m.smtKodu)}">📄</button>`
      : '—';
    html += `<tr data-row="${esc(m.key)}">
      <td class="kod-cell" title="${kodTitle(m.sutKodu)}">${kodHucre(m.sutKodu)}</td>
      <td class="kod-cell" title="${kodTitle(m.tasinirKodu)}">${kodHucre(m.tasinirKodu)}</td>
      <td title="${esc(m.tanim)}">${esc(m.tanim)}</td>
      <td title="${esc(m.smtKodu)}">${esc(m.smtKodu)}</td>
      <td style="text-align:center;">${sartBtn}</td>
      ${cells}
      <td class="row-total" style="font-weight:700;">${row.total ? fmt(row.total) : ''}</td>
    </tr>`;
  }
  // Seçilen görünümde hiç kolon yoksa (örn. henüz kişi eklenmemişse) yönlendirme göster.
  const bosGorunum = !kolonlar.length
    ? `<tr><td colspan="${5 + kolonlar.length + 1}" style="text-align:center;background:#fff7ed;color:#9a3412;padding:10px;">
         Bu görünümde henüz kişi yok. <b>👥 Kişiler</b> penceresinden kişi ekleyin veya 📥 Excel'den yükleyin.
       </td></tr>`
    : '';
  tbody.innerHTML = bosGorunum + (html || `<tr><td colspan="${5 + kolonlar.length + 1}" style="text-align:center;">Kayıt yok</td></tr>`);

  // 5) Toplam satırı (filtreye uyan tüm satırlar üzerinden)
  let grand = 0;
  const kolToplam = {};
  for (const row of visible) {
    grand += row.total;
    for (const kol of kolonlar) kolToplam[kol.id] = (kolToplam[kol.id] || 0) + (row.vals[kol.id] || 0);
  }
  tfoot.innerHTML = toplamSatiriHTML(kolonlar, kolToplam, grand);
  $('grandBadge').textContent = 'Toplam: ' + fmt(grand);
  $('rowBadge').textContent = visible.length + (beforeColFilter !== visible.length ? ' / ' + beforeColFilter : '') + ' satır';
  renderPager(visible.length, sayfa, sayfaSayisi);

  STATE.lastRender = { rows: visible, svcCols: kolonlar, grand };

  // Satırlar yazıldıktan sonra dikey kaydırma çubuğu belirebilir; bu durumda
  // kullanılabilir genişlik azalır. Sütunları son hâle göre bir kez daha
  // hesapla (imza değişmediyse DOM'a dokunulmaz).
  colWidthsGuncelle(kolonlar.length);

  // 6) Olaylar
  tbody.querySelectorAll('.amount-input').forEach(inp => {
    inp.addEventListener('change', async e => {
      const hedef = e.target;
      const key = hedef.dataset.key;
      const kol = kolonlar.find(k => k.id === hedef.dataset.col);
      if (!kol || kol.brans || kol.uyeIds.length !== 1) { hedef.disabled = false; return; }
      const sid = kol.uyeIds[0];
      const val = hedef.value.trim();
      const miktar = val ? Number(val) : 0;
      const svc = STATE.donem.services.find(s => s.id === sid);
      if (!svc) return;
      if (!Number.isFinite(miktar) || miktar < 0) { toast('Geçerli bir miktar girin'); return; }

      const eski = STATE.donem.requests[key] ? (STATE.donem.requests[key][sid] || 0) : 0;
      hedef.disabled = true;
      try {
        let tarih = '';
        if (miktar > 0) {
          // opts: yönetici işareti + önceki değer (kaçtan kaça) saklanır.
          const res = await api.saveRequestByToken(svc.token, STATE.activeDonemId, key, miktar, { yonetici: true, eski });
          tarih = (res && res.tarih) || new Date().toISOString();
          STATE.donem.requests[key] = STATE.donem.requests[key] || {};
          STATE.donem.requests[key][sid] = miktar;
          STATE.donem.requestInfo[key] = STATE.donem.requestInfo[key] || {};
          STATE.donem.requestInfo[key][sid] = { miktar, tarih, y: true, e: eski };
        } else {
          await api.deleteRequestByToken(svc.token, STATE.activeDonemId, key);
          if (STATE.donem.requests[key]) delete STATE.donem.requests[key][sid];
          if (STATE.donem.requestInfo[key]) delete STATE.donem.requestInfo[key][sid];
        }

        // Tam tabloyu yeniden çizmek yerine yalnızca bu hücre/satır ve toplamlar güncellenir.
        const row = (STATE.lastRender.rows || []).find(r => r.m.key === key);
        if (row) {
          row.vals[kol.id] = miktar;
          row.total = kolonlar.reduce((a, k) => a + (row.vals[k.id] || 0), 0);
          if (miktar > 0) row.info[sid] = { miktar, tarih };
          else delete row.info[sid];

          const tr = hedef.closest('tr');
          const totalTd = tr ? tr.querySelector('.row-total') : null;
          if (totalTd) totalTd.textContent = row.total ? fmt(row.total) : '';
        }
        hedef.value = miktar > 0 ? String(miktar) : '';
        // Hücre işaretini anında güncelle (tablo yeniden çizilmez).
        const td = hedef.closest('td');
        if (td) {
          td.classList.toggle('yonetici', miktar > 0);
          let tsDiv = td.querySelector('.cell-ts');
          if (miktar > 0 && tarih) {
            const metin = tsKisa(tarih);
            const degisim = `${fmt(eski)} → ${fmt(miktar)}`;
            if (!tsDiv) {
              tsDiv = document.createElement('div');
              tsDiv.className = 'cell-ts';
              td.appendChild(tsDiv);
            }
            // "👤 5 → 12 · 07.12.2026 01:05"
            tsDiv.textContent = `👤 ${degisim} · ${metin}`;
            tsDiv.title = `Yönetici belirledi: ${degisim} · ${metin}`;
            hedef.title = tsDiv.title;   // hücre ipucu da aynı bilgiyi versin
          } else if (tsDiv) {
            tsDiv.remove();
            hedef.title = '';
          }
        }
        toplamlariYenile();
        // Günlükte ayrı tip: yönetici müdahalesi servis talebinden ayırt edilir.
        api.logEkle('Miktar', miktar > 0 ? 'Yönetici belirledi' : 'Yönetici sildi', svc.name,
          `${row ? row.m.tanim : key} · ${eski} → ${miktar}`);
      } catch (err) {
        hedef.value = eski ? String(eski) : '';
        alert('Kaydedilemedi: ' + err.message);
      } finally {
        hedef.disabled = false;
      }
    });
  });

  tbody.querySelectorAll('[data-sart]').forEach(b => {
    b.onclick = () => sartnameAc(b.dataset.sart);
  });

  thead.querySelectorAll('th[data-sort]').forEach(th => {
    th.onclick = () => {
      const key = th.dataset.sort;
      if (STATE.sortKey === key) STATE.sortDir = -STATE.sortDir;
      else { STATE.sortKey = key; STATE.sortDir = 1; }
      renderMatrix();
    };
  });

  thead.querySelectorAll('select[data-colfilter]').forEach(sel => {
    sel.onchange = () => {
      const k = sel.dataset.colfilter;
      if (sel.value) STATE.colFilters[k] = sel.value;
      else delete STATE.colFilters[k];
      renderMatrix();
    };
  });
}

let _filterTimer = null;
$('mainFilter').addEventListener('input', () => {
  clearTimeout(_filterTimer);
  _filterTimer = setTimeout(renderMatrix, 220);
});
$('mainFilter').addEventListener('keydown', e => {
  if (e.key === 'Enter') { clearTimeout(_filterTimer); renderMatrix(); }
});

$('clearColFiltersBtn').onclick = () => {
  STATE.colFilters = {};
  document.querySelectorAll('#mainThead select[data-colfilter]').forEach(s => { s.value = ''; });
  renderMatrix();
  toast('Sütun filtreleri temizlendi');
};

initGorunum();

// ---------- yönetici şifresi (yalnızca kurum içi mod) ----------
if (dosyaModu) {
  const btn = $('sifreBtn');
  if (btn) {
    btn.classList.remove('hidden');
    btn.onclick = () => {
      const root = $('modalRoot');
      root.innerHTML = `<div class="modal-backdrop">
        <div class="modal" style="max-width:440px;">
          <h3>🔑 Yönetici Şifresi</h3>
          <p class="hint" style="margin:0 0 10px;">Şifre sunucu bilgisayarda saklanır. En az 6 karakter olmalı.</p>
          <label class="mini" for="sifEski">Mevcut şifre</label>
          <input type="password" id="sifEski" autocomplete="current-password" style="width:100%;">
          <label class="mini" for="sifYeni" style="margin-top:8px;">Yeni şifre</label>
          <input type="password" id="sifYeni" autocomplete="new-password" style="width:100%;">
          <label class="mini" for="sifYeni2" style="margin-top:8px;">Yeni şifre (tekrar)</label>
          <input type="password" id="sifYeni2" autocomplete="new-password" style="width:100%;">
          <p class="hint" id="sifHata" style="color:#b91c1c; margin:8px 0 0;"></p>
          <div class="row" style="justify-content:flex-end; margin-top:12px;">
            <button class="btn btn-gray" id="sifIptal">Vazgeç</button>
            <button class="btn" id="sifKaydet">Kaydet</button>
          </div>
        </div>
      </div>`;
      const kapat = () => { root.innerHTML = ''; };
      root.querySelector('.modal-backdrop').addEventListener('click', e => {
        if (e.target === root.querySelector('.modal-backdrop')) kapat();
      });
      $('sifIptal').onclick = kapat;
      $('sifKaydet').onclick = async () => {
        const eski = $('sifEski').value;
        const yeni = $('sifYeni').value;
        const yeni2 = $('sifYeni2').value;
        const hata = $('sifHata');
        hata.textContent = '';
        if (yeni.length < 6) { hata.textContent = 'Yeni şifre en az 6 karakter olmalı.'; return; }
        if (yeni !== yeni2) { hata.textContent = 'Yeni şifreler aynı değil.'; return; }
        $('sifKaydet').disabled = true;
        try {
          await sifreDegistir(eski, yeni);
          kapat();
          toast('Şifre değiştirildi.');
        } catch (e) {
          hata.textContent = (e && e.message) || 'Değiştirilemedi.';
        } finally {
          const b = $('sifKaydet');
          if (b) b.disabled = false;
        }
      };
      setTimeout(() => { const el = $('sifEski'); if (el) el.focus(); }, 50);
    };
  }
}

// Kurum içi modda Firestore'a özgü metinleri düzelt.
(function modMetinleri() {
  if (!dosyaModu) return;
  const depoNotu = $('sartDepoNotu');
  if (depoNotu) {
    depoNotu.innerHTML = 'Dosyalar sunucu bilgisayardaki <b>veri</b> klasöründe gerçek dosya olarak saklanır; ' +
      'yer sınırı disk kapasitesidir. Yedek için bu klasörü kopyalayın.';
  }
})();

/* ---------------- Aktarım: Firestore → bu sunucu ---------------- */
// Kart yalnızca kurum içi modda görünür; Firebase SDK'sı düğmeye basılınca yüklenir.
if (dosyaModu) {
  const kart = $('gocKart');
  const rozet = $('gocRozet');
  if (kart) kart.classList.remove('hidden');

  // Yerelde ne olduğunu rozet olarak göster (kaç dönem / servis var).
  const ozetYaz = (h) => {
    if (!rozet || !h) return;
    const parca = [];
    if (h.donemler) parca.push(h.donemler + ' dönem');
    if (h.servisler) parca.push(h.servisler + ' servis');
    if (h.sartnameler) parca.push(h.sartnameler + ' şartname');
    rozet.textContent = parca.length ? parca.join(' · ') : 'boş';
    rozet.title = 'Bu sunucuda bulunan veri';
  };
  // Rozet giriş yapıldıktan sonra doldurulur (önce /api/durum 401 döner).
  window.__gocOzetYaz = ozetYaz;
  window.__gocRozetYenile = async () => {
    try {
      const m = await import('./goc.js');
      ozetYaz((await m.hedefDurum()).hedef);
    } catch (e) { /* rozet yalnızca bilgi amaçlı */ }
  };

  const btn = $('gocAcBtn');
  if (btn) {
    btn.onclick = () => {
      if (window.__gocRozetYenile) window.__gocRozetYenile();
      gocPenceresi(ozetYaz);
    };
  }
}

function gocPenceresi(ozetYaz) {
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal" style="max-width:560px;">
      <h3>📥 Firestore'dan Aktar</h3>
      <p class="hint" style="margin:0 0 10px;">
        İnternet modundaki tüm veriler bu sunucuya kopyalanır: dönemler, malzemeler,
        servis linkleri, talepler, kişiler ve <b>şartname dosyaları</b>.<br>
        Aynı dönem/servis tekrar aktarılırsa <b>üzerine yazılır</b>; mevcut linkleriniz bozulmaz.
      </p>

      <label class="mini" for="gocEposta">Firebase yönetici e-postası</label>
      <input type="email" id="gocEposta" autocomplete="username" style="width:100%;"
             placeholder="ornek@kurum.com">

      <label class="mini" for="gocSifre" style="margin-top:8px;">Firebase şifresi</label>
      <input type="password" id="gocSifre" autocomplete="current-password" style="width:100%;">

      <label class="sart-check" style="margin-top:10px;" title="Şartname dosyaları en uzun süren adımdır">
        <input type="checkbox" id="gocSart" checked>
        Şartname dosyalarını da aktar (önerilir)
      </label>

      <p class="hint" id="gocUyari" style="color:#b45309; margin:8px 0 0;"></p>
      <div id="gocIlerleme" class="hidden" style="margin-top:10px;">
        <div style="height:10px; background:#e5e7eb; border-radius:6px; overflow:hidden;">
          <div id="gocCubuk" style="height:100%; width:0%; background:#ea580c; transition:width .2s;"></div>
        </div>
        <div class="hint" id="gocMesaj" style="margin-top:6px; font-size:12px;">Hazır</div>
      </div>
      <div id="gocSonuc" class="hidden" style="margin-top:10px;"></div>

      <div class="row" style="justify-content:flex-end; margin-top:12px;">
        <button class="btn btn-gray" id="gocKapat">Kapat</button>
        <button class="btn btn-orange" id="gocBaslat">Aktarımı Başlat</button>
      </div>
    </div>
  </div>`;

  const kapat = () => { root.innerHTML = ''; };
  const backdrop = root.querySelector('.modal-backdrop');
  backdrop.addEventListener('click', e => { if (e.target === backdrop) kapat(); });
  $('gocKapat').onclick = kapat;

  let iptal = false;
  $('gocBaslat').onclick = async () => {
    const eposta = $('gocEposta').value.trim();
    const sifre = $('gocSifre').value;
    const uyari = $('gocUyari');
    uyari.textContent = '';
    if (!eposta) { uyari.textContent = 'E-posta girin.'; return; }
    if (!sifre) { uyari.textContent = 'Firebase şifresini girin.'; return; }

    const btn = $('gocBaslat');
    btn.textContent = 'Vazgeç';
    const basladi = btn.dataset.calisiyor === '1';
    if (!basladi) {
      btn.dataset.calisiyor = '1';
      $('gocIlerleme').classList.remove('hidden');
      iptal = false;
      let modul;
      try {
        modul = await import('./goc.js');
      } catch (e) {
        uyari.textContent = 'Aktarım modülü yüklenemedi: ' + ((e && e.message) || e);
        btn.textContent = 'Aktarımı Başlat';
        btn.dataset.calisiyor = '';
        return;
      }
      const cubuk = $('gocCubuk');
      const mesaj = $('gocMesaj');
      try {
        const sonuc = await modul.firestoreAktar({
          eposta, sifre,
          yapilandirma: firebaseConfig,
          sartnamelerDahil: $('gocSart').checked,
          iptalMi: () => iptal,
          ilerleme: ({ oran, mesaj: m }) => {
            cubuk.style.width = Math.round((oran || 0) * 100) + '%';
            mesaj.textContent = m || '';
          }
        });
        const s = $('gocSonuc');
        s.classList.remove('hidden');
        s.innerHTML = `<div class="sart-ok" style="padding:10px; border-radius:8px;">
          <b>✅ Aktarım tamamlandı</b>
          <div style="margin-top:6px; font-size:13px;">
            ${sonuc.donemler} dönem · ${sonuc.malzemeler} malzeme · ${sonuc.servisler} servis<br>
            ${sonuc.istekler} talep satırı · ${sonuc.genelLinkler} genel link (${sonuc.kisiler} kişi)<br>
            ${sonuc.sartnameler} şartname dosyası${sonuc.sartnameAtlana ? ' · ' + sonuc.sartnameAtlana + ' atlandı' : ''}
            ${sonuc.talepler ? '<br>' + sonuc.talepler + ' bekleyen başvuru aktarıldı' : ''}
          </div>
          ${(sonuc.uyarilar || []).length
            ? `<details style="margin-top:8px;"><summary style="cursor:pointer;">${sonuc.uyarilar.length} uyarı</summary>
                 <div class="hint" style="white-space:pre-line; margin-top:6px; font-size:11px;">${esc(sonuc.uyarilar.slice(0, 30).join('\\n'))}</div>
               </details>`
            : ''}
        </div>`;
        mesaj.textContent = 'Tamamlandı.';
        cubuk.style.width = '100%';
        ozetYaz(sonuc.hedef);
        await loadDonemler();
        if (STATE.activeDonemId) { try { await openDonem(STATE.activeDonemId); } catch (e) { /* yoksay */ } }
        toast('Aktarım tamamlandı');
      } catch (e) {
        uyari.textContent = (e && e.message) || 'Aktarım başarısız.';
        mesaj.textContent = 'Durduruldu.';
      } finally {
        btn.textContent = 'Aktarımı Başlat';
        btn.dataset.calisiyor = '';
      }
      return;
    }
    // İkinci basış = vazgeç
    iptal = true;
    btn.textContent = 'Durduruluyor…';
  };
}

// Linklerin hangi adresi gösterdiğini panelde görünür kıl (web.app / firebaseapp.com / kendi alan adı).
(function linkTabanYaz() {
  // Kurum içi modda adres sunucunun ağ IP'sidir; internet modunda yayındaki adres.
  const tam = dosyaModu
    ? String(PORTAL_BASE_URL || '').replace(/\{token\}.*$/, '')
    : String(cfgMod.portalTabanAdresi ? cfgMod.portalTabanAdresi() : '');
  const taban = tam.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!taban) return;
  document.querySelectorAll('.link-taban').forEach(el => {
    const digerleri = SUNUCU_ADRESLERI.slice(1);
    el.innerHTML = `🔗 Linkler şu adresi gösteriyor: <b>${esc(taban)}</b>`;
    el.title = dosyaModu
      ? ('Servisler bu adresi kullanacak. Bu bilgisayarda başka adresler de var: ' +
         (digerleri.length ? digerleri.join(', ') : '—') +
         '. Servislerin açamadığı bir adres görüyorsanız sunucunun ağ IP\'sini kullanın.')
      : 'Panel hangi adresten açıldıysa linkler de o adresi gösterir. Yerel önizlemede ve onrender.com adresinde sabit web.app adresi kullanılır.';
  });
})();

$('exportXlsxBtn').onclick = () => {
  exportMatrixXlsx().catch(e => alert('Excel oluşturulamadı: ' + (e && e.message ? e.message : e)));
};

async function exportMatrixXlsx() {
  if (!STATE.donem) return toast('Önce bir dönem açın');
  if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
  const hazir = await ensureXlsx();
  if (!hazir) return alert('Excel kütüphanesi yüklenemedi. Yerel kütüphane ve internet bağlantınızı kontrol edin.');

  const svcCols = STATE.lastRender.svcCols.length ? STATE.lastRender.svcCols : STATE.donem.services;
  const rows = STATE.lastRender.rows || [];
  if (!rows.length) return toast('Dışa aktarılacak satır yok');

  const svcName = s => String(s.name || '').trim() || '(adsız)';
  const head = ['SutKodu', 'Taşınır Kodu', 'Malzeme Tanımı', 'SMT Kodu']
    .concat(svcCols.map(svcName))
    .concat(['TOPLAM']);

  const aoa = [head];
  for (const row of rows) {
    const line = [row.m.sutKodu || '', row.m.tasinirKodu || '', row.m.tanim || '', row.m.smtKodu || ''];
    for (const s of svcCols) line.push(row.vals[s.id] || '');
    line.push(row.total || '');
    aoa.push(line);
  }
  const totalLine = ['TOPLAM', '', '', ''];
  for (const s of svcCols) {
    let t = 0;
    for (const row of rows) t += row.vals[s.id] || 0;
    totalLine.push(t || '');
  }
  totalLine.push(STATE.lastRender.grand || '');
  aoa.push(totalLine);

  const flat = [['Servis', 'SutKodu', 'Taşınır Kodu', 'Malzeme Tanımı', 'Miktar', 'Tarih / Saat']];
  for (const row of rows) {
    for (const s of svcCols) {
      const miktar = row.vals[s.id] || 0;
      if (!miktar) continue;
      const rec = row.info ? row.info[s.id] : null;
      flat.push([
        svcName(s), row.m.sutKodu || '', row.m.tasinirKodu || '', row.m.tanim || '',
        miktar, rec && rec.tarih ? fmtTs(rec.tarih) : ''
      ]);
    }
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'İstek Tablosu');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(flat), 'İstek Listesi');

  const fileName = `istek-${dosyaAdiSlug(STATE.donem.ad)}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  try {
    XLSX.writeFile(wb, fileName);
    toast('Excel indirildi');
  } catch (e) {
    try {
      const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
      const a = document.createElement('a');
      a.href = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64;
      a.download = fileName;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      toast('Excel indirildi');
    } catch (e2) {
      alert('Excel oluşturulamadı: ' + (e2 && e2.message ? e2.message : e2));
    }
  }
}

/* ---------------- Çıktı / Rapor (servisler dahil & hariç) ---------------- */

const HASTANE_ADI = 'T.C. SAĞLIK BAKANLIĞI — YOZGAT ŞEHİR HASTANESİ';

function satirVerisi() {
  const svcCols = STATE.donem.services;
  const infoAll = STATE.donem.requestInfo || {};
  return STATE.donem.materials.map(m => {
    const vals = {};
    let total = 0;
    for (const s of svcCols) {
      const v = cellRaw(m, s.id);
      vals[s.id] = v;
      total += v;
    }
    return { m, vals, total, info: infoAll[m.key] || {} };
  });
}

function ciktiSatirlari(kapsam) {
  if (kapsam === 'filtre') return (STATE.lastRender.rows || []).slice();
  const hepsi = satirVerisi();
  if (kapsam === 'hepsi') return hepsi;
  return hepsi.filter(r => r.total > 0);
}

function ciktiModel(opts) {
  const d = STATE.donem;
  const svcCols = d.services;
  const rows = ciktiSatirlari(opts.kapsam);
  const aySure = Number(d.aySure) || 0;
  const kalem = rows.length;
  const svcAdlari = svcCols
    .filter(s => rows.some(r => (r.vals[s.id] || 0) > 0))
    .map(s => String(s.name || '').trim() || '(adsız)');
  const svcSayisi = svcAdlari.length;

  // Servisler hariç çıktıda servislerden hiç söz edilmez; dahil çıktıda
  // "hastanemiz sarf depo ve X servis" ifadesi kullanılır.
  const talepEden = opts.dahil ? talepEdenIfadesi(svcAdlari) : 'hastanemiz';
  // Dönem adı zaten "A Grubu" içeriyorsa cümlede ikinci kez yazılmaz.
  const grup = /a\s*grubu/i.test(String(d.ad || '')) ? '' : 'A Grubu ';
  const donemTxt = `${d.ad}${aySure ? ` ${aySure} aylık` : ''}`;
  const metin =
    `Yozgat Şehir Hastanesi'nin ${donemTxt} döneminde ${grup}tıbbi sarf malzeme ihtiyacı için ` +
    'hazırlanan talep listesidir. ' +
    (kalem
      ? `Listede toplam ${kalem} kalem malzeme ${talepEden} tarafından talep edilmiştir.`
      : 'Listede malzeme bulunmamaktadır.');

  let basliklar, satirlar, altlik;
  if (opts.dahil) {
    basliklar = ['#', 'SutKodu', 'Taşınır Kodu', 'Malzeme Tanımı', 'SMT Kodu']
      .concat(svcCols.map(s => String(s.name || '').trim() || '(adsız)'))
      .concat(['TOPLAM']);
    satirlar = rows.map((r, i) => [i + 1, r.m.sutKodu || '', r.m.tasinirKodu || '', r.m.tanim || '', r.m.smtKodu || '']
      .concat(svcCols.map(s => r.vals[s.id] || ''))
      .concat([r.total || '']));
    altlik = ['', '', '', 'TOPLAM (kalem)', '']
      .concat(svcCols.map(s => {
        const n = rows.filter(r => (r.vals[s.id] || 0) > 0).length;
        return n ? `${n} kalem` : '';
      }))
      .concat([`${kalem} kalem`]);
  } else {
    basliklar = ['#', 'SutKodu', 'Taşınır Kodu', 'Malzeme Tanımı', 'SMT Kodu', 'Branş', 'Miktar'];
    satirlar = rows.map((r, i) =>
      [i + 1, r.m.sutKodu || '', r.m.tasinirKodu || '', r.m.tanim || '', r.m.smtKodu || '',
        (r.m.branslar || []).join(', '), r.total || '']);
    altlik = ['TOPLAM', '', '', `${kalem} kalem malzeme`, '', '', ''];
  }

  return {
    metin, basliklar, satirlar, altlik, kalem, svcSayisi, svcAdlari, aySure, dahil: !!opts.dahil,
    not: String(opts.not || '').trim()
  };
}

// "hastanemiz sarf depo", "hastanemiz sarf depo ve Ameliyathane servisi",
// "hastanemiz sarf depo, A ve B servisleri", çok servis varsa "... ve 22 servis"
function talepEdenIfadesi(adlar) {
  const n = (adlar || []).length;
  if (!n) return 'hastanemiz sarf depo';
  if (n > 6) return `hastanemiz sarf depo ve ${n} servis`;
  if (n === 1) return `hastanemiz sarf depo ve ${adlar[0]} servisi`;
  return `hastanemiz sarf depo, ${adlar.slice(0, -1).join(', ')} ve ${adlar[n - 1]} servisleri`;
}

function ciktiMerkez(m, i) {
  if (i === 0) return true;
  if (m.dahil) return i >= 5;
  return i === m.basliklar.length - 1;
}

// Yazdırmada branş sütunu yer almaz; Excel çıktısı branş sütununu korur.
function branssiz(m) {
  const k = m.basliklar.indexOf('Branş');
  if (k < 0) return m;
  const kes = a => a.filter((_, i) => i !== k);
  return { ...m, basliklar: kes(m.basliklar), satirlar: m.satirlar.map(kes), altlik: kes(m.altlik) };
}

// Çıktıyı yazdırma penceresinin sayfalayabileceği parçalara ayırır.
// header  : her sayfada yinelenen başlık
// rows    : tablo satırları (toplam satırı en sonda)
// blocks  : bölünmemesi gereken bloklar (imza kutuları)
function ciktiParcalari(model) {
  const m = branssiz(model);
  const d = STATE.donem;
  const now = new Date();
  const tarih = now.toLocaleDateString('tr-TR');
  const saat = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const imza = $('ciktiImza') && $('ciktiImza').checked;

  const headHtml = m.basliklar.map(h => `<th>${esc(String(h))}</th>`).join('');
  const rows = m.satirlar.map((r, i) => `<tr${i % 2 ? ' class="alt"' : ''}>` + r.map((c, k) =>
    `<td style="text-align:${ciktiMerkez(m, k) ? 'center' : 'left'};">${esc(String(c))}</td>`
  ).join('') + '</tr>');

  let footHtml;
  if (m.dahil) {
    const svcN = STATE.donem.services.length;
    footHtml = `<td colspan="5" style="text-align:right;">TOPLAM (kalem)</td>` +
      m.altlik.slice(5, 5 + svcN).map(c => `<td style="text-align:center;">${esc(String(c))}</td>`).join('') +
      `<td style="text-align:center;">${esc(String(m.kalem + ' kalem'))}</td>`;
  } else {
    footHtml = `<td colspan="${m.basliklar.length - 1}" style="text-align:right;">TOPLAM — ${m.kalem} kalem malzeme</td><td></td>`;
  }
  rows.push(`<tr class="sum-row">${footHtml}</tr>`);

  const imzaHtml = imza ? `<div class="sig">
      <div><span class="lbl">HAZIRLAYAN</span><div class="sub">Ad Soyad / İmza</div></div>
      <div><span class="lbl">KONTROL EDEN</span><div class="sub">Ad Soyad / İmza</div></div>
      <div><span class="lbl">ONAYLAYAN</span><div class="sub">Başhekim / İmza — Kaşe</div></div>
    </div>` : '';

  return {
    header: `<div class="org">${esc(HASTANE_ADI)}</div>
      <div class="ttl">A GRUBU TIBBİ SARF MALZEME TALEP LİSTESİ</div>
      <div class="ttl2">${m.dahil ? 'Servisler dahil — her servis ayrı sütun' : 'Servisler hariç — malzeme bazında toplam'}</div>
      <div class="hr"></div>
      <table class="info"><tr>
        <td><b>Dönem:</b> ${esc(d.ad || '')}</td>
        <td><b>İhale süresi:</b> ${m.aySure ? esc(m.aySure + ' aylık') : '—'}</td>
        <td><b>Kalem sayısı:</b> ${m.kalem}</td>
        ${m.dahil && m.svcSayisi ? `<td><b>Servis sayısı:</b> ${m.svcSayisi}</td>` : ''}
        <td><b>Tarih:</b> ${esc(tarih)} ${esc(saat)}</td>
      </tr></table>
      <p class="desc">${esc(m.metin)}</p>
      ${m.not ? `<p class="note">${esc(m.not)}</p>` : ''}`,
    tableHead: `<tr>${headHtml}</tr>`,
    rows,
    blocks: imzaHtml ? [{ grup: 'imza', html: imzaHtml }] : [],
    altBilgi: `Oluşturan: ${esc((STATE.user && STATE.user.email) || '—')} · ${esc(HASTANE_ADI)} · ${esc(tarih)} ${esc(saat)}`
  };
}

const CIKTI_CSS = `
  .org { font-size: 13px; font-weight: 700; text-align: center; }
  .ttl { font-size: 12px; font-weight: 700; text-align: center; letter-spacing: .7px; margin-top: 2px; }
  .ttl2 { font-size: 10px; text-align: center; color: #475569; margin-top: 1px; }
  .hr { border-top: 2px solid #0f172a; margin: 5px 0 7px; }
  .info { width: 100%; font-size: 10.5px; border-collapse: collapse; }
  .info td { padding: 1px 3px; }
  .desc { font-size: 10.5px; line-height: 1.5; margin: 6px 0 4px; text-align: justify; }
  .note { font-size: 10.5px; font-style: italic; margin: 2px 0 6px; }
  table.pd { width: 100%; border-collapse: collapse; font-size: 10px; }
  table.pd th, table.pd td { border: 1px solid #334155; padding: 2px 4px; vertical-align: top; }
  table.pd th { background: #1e40af; color: #fff; }
  table.pd .sum-row td { background: #fef3c7; font-weight: 700; }
  table.pd tbody tr.alt td { background: #f8fafc; }
  .sig { display: flex; gap: 10px; padding-top: 12px; break-inside: avoid; page-break-inside: avoid; }
  .sig > div { flex: 1; border: 1.2px solid #334155; border-radius: 5px; height: 88px; position: relative; padding: 6px; }
  .sig .lbl { font-size: 9.5px; font-weight: 700; color: #475569; }
  .sig .sub { position: absolute; bottom: 5px; left: 6px; right: 6px; font-size: 9px; color: #64748b; border-top: 1px dashed #cbd5e1; padding-top: 2px; }
`;

function yazdirPenceresi(parcalar, baslik, yon) {
  const sonuc = sayfaliYazdir({
    baslik,
    yon,
    header: parcalar.header,
    tableHead: parcalar.tableHead,
    rows: parcalar.rows,
    blocks: parcalar.blocks,
    altBilgi: parcalar.altBilgi,
    css: CIKTI_CSS
  });
  if (sonuc === 'blocked') toast('Yazdırma penceresi engellendi — açılır pencereye izin verin');
}

function dosyaAdiSlug(s) {
  const map = { 'ç': 'c', 'ğ': 'g', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'Ç': 'C', 'Ğ': 'G', 'İ': 'I', 'Ö': 'O', 'Ş': 'S', 'Ü': 'U' };
  return String(s || 'donem')
    .replace(/[çğıöşüÇĞİÖŞÜ]/g, c => map[c] || c)
    .replace(/[^\w\-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'donem';
}

function xlsxKaydet(wb, fileName) {
  try {
    XLSX.writeFile(wb, fileName);
  } catch (e) {
    const b64 = XLSX.write(wb, { bookType: 'xlsx', type: 'base64' });
    const a = document.createElement('a');
    a.href = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + b64;
    a.download = fileName;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }
}

async function ciktiExcel(m) {
  if (!m.satirlar.length) return toast('Seçilen kapsamda malzeme yok');
  if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
  const hazir = await ensureXlsx();
  if (!hazir) return alert('Excel kütüphanesi yüklenemedi. Yerel kütüphane ve internet bağlantınızı kontrol edin.');

  const d = STATE.donem;
  const now = new Date();
  const aoa = [
    [HASTANE_ADI],
    ['A GRUBU TIBBİ SARF MALZEME TALEP LİSTESİ'],
    [`Dönem: ${d.ad || ''}`, '', `İhale süresi: ${m.aySure ? m.aySure + ' aylık' : '—'}`, '', `Tarih: ${now.toLocaleDateString('tr-TR')}`],
    [`Kapsam: ${m.dahil ? 'Servisler dahil' : 'Servisler hariç'} · ${m.kalem} kalem` +
      (m.dahil && m.svcSayisi ? ` · ${m.svcSayisi} servis` : '')],
    [m.metin]
  ];
  if (m.not) aoa.push([m.not]);
  aoa.push([]);
  aoa.push(m.basliklar);
  m.satirlar.forEach(r => aoa.push(r));
  aoa.push(m.altlik);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = m.basliklar.map((h, i) => ({ wch: i === 3 ? 58 : (i === 0 ? 5 : 16) }));
  ws['!freeze'] = { xSplit: 0, ySplit: 7 };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Talep Listesi');

  const ad = dosyaAdiSlug(d.ad);
  xlsxKaydet(wb, `talep-${ad}-${m.dahil ? 'servisli' : 'servissiz'}-${now.toISOString().slice(0, 10)}.xlsx`);
  toast('Excel indirildi');
}

{
  const btn = $('ciktiBtn');
  if (btn) btn.onclick = () => openCiktiModal();
}

function openCiktiModal() {
  if (!STATE.donem) return toast('Önce bir dönem açın');
  if (!STATE.donem.materials.length) return toast('Bu dönemde malzeme yok — önce Excel yükleyin');

  const filtreSayi = (STATE.lastRender.rows || []).length;
  const talepSayi = satirVerisi().filter(r => r.total > 0).length;
  const root = $('modalRoot');

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide" style="width:min(1100px,96vw);">
      <h3>🖨 Çıktı / Rapor</h3>
      <label>Servis sütunları</label>
      <div class="seg">
        <label class="seg-i">
          <input type="radio" name="ciktiServis" value="haric" checked>
          <span class="seg-t"><b>Servisler hariç</b><span class="hint">Her malzeme tek satır · toplam miktar (servis ve branş sütunu yok)</span></span>
        </label>
        <label class="seg-i">
          <input type="radio" name="ciktiServis" value="dahil">
          <span class="seg-t"><b>Servisler dahil</b><span class="hint">Her servis ayrı sütun · satır sonunda toplam</span></span>
        </label>
      </div>
      <label for="ciktiKapsam" style="margin-top:12px;">Kapsam</label>
      <select id="ciktiKapsam" style="width:100%;">
        <option value="talep">Sadece talebi olanlar (${talepSayi} kalem)</option>
        <option value="filtre">Ekrandaki sıralama / filtre (${filtreSayi} satır)</option>
        <option value="hepsi">Tüm malzemeler (${STATE.donem.materials.length} satır)</option>
      </select>
      <label for="ciktiNot" style="margin-top:12px;">Ek açıklama (opsiyonel)</label>
      <textarea id="ciktiNot" rows="2" placeholder="ör. İhale komisyonuna sunulmak üzere hazırlanmıştır."></textarea>
      <label for="ciktiYon" style="margin-top:12px;">Yazdırma yönü</label>
      <select id="ciktiYon" style="width:100%;">
        <option value="yatay" selected>Yatay (geniş sayfa)</option>
        <option value="dikey">Dikey (portre)</option>
      </select>
      <label class="chk" style="margin-top:10px;"><input type="checkbox" id="ciktiImza" checked> İmza alanları ekle</label>
      <div class="cikti-ozet" id="ciktiOzet"></div>
      <div class="actions">
        <button class="btn btn-gray" id="ciktiIptal">İptal</button>
        <button class="btn btn-sm btn-green" id="ciktiExcelBtn">⬇️ Excel</button>
        <button class="btn btn-green" id="ciktiYazdirBtn">🖨 Yazdır</button>
      </div>
    </div>
  </div>`;

  const secili = () => ({
    dahil: document.querySelector('input[name="ciktiServis"]:checked').value === 'dahil',
    kapsam: $('ciktiKapsam').value,
    yon: $('ciktiYon').value,
    not: $('ciktiNot').value
  });

  const ozetle = () => {
    const s = secili();
    const m = ciktiModel(s);
    $('ciktiOzet').textContent = `${m.kalem} kalem · ` +
      (m.dahil ? `${m.svcSayisi} servis · ` : '') +
      (m.aySure ? `${m.aySure} aylık` : 'süre tanımsız') +
      ` · ${m.dahil ? 'servisler dahil' : 'servisler hariç'}` +
      ` · ${s.yon === 'dikey' ? 'dikey' : 'yatay'} sayfa`;
  };

  root.querySelectorAll('input[name="ciktiServis"], #ciktiKapsam, #ciktiYon, #ciktiNot').forEach(el => {
    el.addEventListener('input', ozetle);
    el.addEventListener('change', ozetle);
  });
  ozetle();

  $('ciktiIptal').onclick = () => { root.innerHTML = ''; };
  $('ciktiYazdirBtn').onclick = () => {
    const s = secili();
    const m = ciktiModel(s);
    if (!m.satirlar.length) return toast('Seçilen kapsamda malzeme yok');
    const parcalar = ciktiParcalari(m); // imza onay kutusu modal kapanmadan okunmalı
    root.innerHTML = '';
    yazdirPenceresi(parcalar, 'Talep Listesi', s.yon);
  };
  $('ciktiExcelBtn').onclick = async () => {
    const m = ciktiModel(secili());
    if (!m.satirlar.length) return toast('Seçilen kapsamda malzeme yok');
    const btn = $('ciktiExcelBtn');
    if (btn) btn.disabled = true;
    try {
      await ciktiExcel(m);
    } catch (e) {
      alert('Excel oluşturulamadı: ' + (e && e.message ? e.message : e));
    } finally {
      if (btn) btn.disabled = false;
    }
  };
}

/* ---------------- Değişiklik günlüğü ---------------- */

async function openLogModal() {
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide" style="width:min(1100px,96vw);">
      <h3>📜 Değişiklik Günlüğü</h3>
      <div class="row" style="margin-top:8px;">
        <input type="text" id="logAra" placeholder="🔍 kullanıcı / işlem / hedef ara..." style="flex:1;min-width:180px;">
        <button class="btn btn-sm btn-gray" id="logYenile">↻ Yenile</button>
        <button class="btn btn-sm btn-gray" id="logKapat">Kapat</button>
      </div>
      <div class="modal-table-wrap">
        <table class="modal-table">
          <thead><tr><th>Zaman</th><th>Kullanıcı</th><th>Tip</th><th>İşlem</th><th>Hedef</th><th>Detay</th></tr></thead>
          <tbody id="logBody"><tr><td colspan="6">Yükleniyor...</td></tr></tbody>
        </table>
      </div>
      <div class="small-note" style="margin-top:8px;">Son 300 kayıt gösterilir. Günlük yalnızca yöneticiye açıktır.</div>
    </div>
  </div>`;

  let kayitlar = [];
  let acik = true;
  // Modal yüklenirken kapatılırsa DOM'dan kalkan elemanlara yazmaya çalışma.
  const govde = () => (acik ? $('logBody') : null);

  const ciz = () => {
    const body = govde();
    if (!body) return;
    const q = aramaNormal($('logAra').value);
    const list = q
      ? kayitlar.filter(k => aramaNormal(`${k.kullanici} ${k.tip} ${k.islem} ${k.hedef} ${k.detay}`).includes(q))
      : kayitlar;
    body.innerHTML = list.length
      ? list.map(k => {
          // Yönetici müdahalesi satırı gözle ayırt edilsin.
          const yonetici = /Yönetici/.test(k.islem || '');
          return `<tr${yonetici ? ' class="log-yonetici"' : ''}>
          <td>${esc(fmtTs(k.zaman))}</td>
          <td>${esc(k.kullanici || '')}</td>
          <td>${esc(k.tip || '')}</td>
          <td>${yonetici ? '👤 ' : ''}${esc(k.islem || '')}</td>
          <td>${esc(k.hedef || '')}</td>
          <td class="detay">${esc(k.detay || '')}</td>
        </tr>`;
        }).join('')
      : '<tr><td colspan="6" style="text-align:center;">Kayıt yok</td></tr>';
  };
  const yukle = async () => {
    const body = govde();
    if (!body) return;
    body.innerHTML = '<tr><td colspan="6">Yükleniyor...</td></tr>';
    try {
      kayitlar = await api.listLog(300);
      ciz();
    } catch (e) {
      const b = govde();
      if (b) b.innerHTML = `<tr><td colspan="6">Günlük yüklenemedi: ${esc(api.firebaseHata(e))}</td></tr>`;
    }
  };

  $('logKapat').onclick = () => { acik = false; root.innerHTML = ''; };
  $('logYenile').onclick = yukle;
  $('logAra').oninput = ciz;
  await yukle();
}

/* ---------------- Rapor ---------------- */

function raporVerisi() {
  if (!STATE.donem) return null;
  const donem = STATE.donem;
  const svcCols = donem.services || [];
  const svcStats = svcCols.map(s => ({ id: s.id, name: String(s.name || '').trim() || '(adsız)', kalem: 0, toplam: 0 }));
  const svcIndex = new Map(svcStats.map(s => [s.id, s]));
  const bransMap = new Map();
  const enCok = [];
  let kalem = 0, toplam = 0;

  for (const m of donem.materials || []) {
    let t = 0;
    for (const s of svcCols) {
      const v = cellRaw(m, s.id);
      if (!v) continue;
      t += v;
      const st = svcIndex.get(s.id);
      if (st) { st.kalem += 1; st.toplam += v; }
    }
    if (!t) continue;
    kalem += 1;
    toplam += t;
    enCok.push({ m, total: t });

    const branslar = Array.isArray(m.branslar) && m.branslar.length ? m.branslar : ['(branş yok)'];
    for (const b of branslar) {
      const cur = bransMap.get(b) || { ad: b, kalem: 0, toplam: 0 };
      cur.kalem += 1;
      cur.toplam += t;
      bransMap.set(b, cur);
    }
  }

  enCok.sort((a, b) => b.total - a.total);
  return {
    malzemeSayisi: (donem.materials || []).length,
    kalem, toplam,
    svcStats: svcStats.sort((a, b) => b.toplam - a.toplam),
    branslar: Array.from(bransMap.values()).sort((a, b) => b.toplam - a.toplam),
    enCok: enCok.slice(0, 15)
  };
}

function raporYazdir(r, tarih) {
  const d = STATE.donem || {};
  const esc2 = s => esc(s);
  const svcRows = r.svcStats.map(s => `<tr><td>${esc2(s.name)}</td><td class="num">${s.kalem}</td><td class="num">${s.toplam ? fmt(s.toplam) : ''}</td></tr>`).join('');
  const bransRows = r.branslar.map(b => `<tr><td>${esc2(b.ad)}</td><td class="num">${b.kalem}</td><td class="num">${b.toplam ? fmt(b.toplam) : ''}</td></tr>`).join('');
  const enCokRows = r.enCok.map(x => `<tr><td>${esc2(x.m.tanim || '')}</td><td>${esc2(x.m.tasinirKodu || '')}</td><td class="num">${fmt(x.total)}</td></tr>`).join('');
  const w = window.open('', '_blank');
  if (!w) return toast('Yazdırma penceresi engellendi — açılır pencereye izin verin');
  w.document.write(`<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Rapor — ${esc2(d.ad || '')}</title>
  <style>
    @page{size:A4 landscape;margin:10mm}
    body{font-family:'Segoe UI',Tahoma,sans-serif;color:#0f172a;font-size:11px}
    h1{font-size:17px;margin:0 0 2px} h2{font-size:12px;margin:14px 0 5px;color:#334155}
    .meta{color:#64748b;font-size:10px;margin-bottom:10px}
    table{width:100%;border-collapse:collapse;margin-bottom:6px}
    th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left}
    th{background:#f1f5f9;font-size:10px;text-transform:uppercase}
    td.num{text-align:right;font-variant-numeric:tabular-nums}
    .kutular{display:flex;gap:8px;margin:8px 0}
    .kutu{border:1px solid #cbd5e1;border-radius:6px;padding:7px 10px;min-width:110px}
    .kutu b{display:block;font-size:16px;color:#1d4ed8}
    .kutu span{font-size:9px;color:#64748b}
  </style></head><body>
  <h1>${esc2(d.ad || 'Rapor')} — Talep Raporu</h1>
  <div class="meta">${esc2(tarih)} · ${r.malzemeSayisi} malzeme · ${r.svcStats.length} servis · ${r.kalem} talepli kalem</div>
  <div class="kutular">
    <div class="kutu"><b>${r.malzemeSayisi}</b><span>Malzeme</span></div>
    <div class="kutu"><b>${r.kalem}</b><span>Talepli kalem</span></div>
    <div class="kutu"><b>${fmt(r.toplam || 0)}</b><span>Toplam miktar</span></div>
    <div class="kutu"><b>${r.svcStats.filter(s => s.toplam > 0).length}</b><span>Talep giren servis</span></div>
  </div>
  <h2>Servisler</h2><table><thead><tr><th>Servis</th><th>Kalem</th><th>Toplam</th></tr></thead><tbody>${svcRows}</tbody></table>
  <h2>Branşlar</h2><table><thead><tr><th>Branş</th><th>Kalem</th><th>Toplam</th></tr></thead><tbody>${bransRows}</tbody></table>
  <h2>En Çok Talep Edilen 15 Malzeme</h2><table><thead><tr><th>Malzeme</th><th>Taşınır Kodu</th><th>Toplam</th></tr></thead><tbody>${enCokRows}</tbody></table>
  </body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
}

async function openRaporModal() {
  if (!STATE.donem) return toast('Önce bir dönem açın');
  const r = raporVerisi();
  if (!r) return;
  const tarih = new Date().toLocaleString('tr-TR');
  const root = $('modalRoot');

  const svcRows = r.svcStats.map(s => `<tr><td>${esc(s.name)}</td><td>${s.kalem}</td><td style="text-align:right;">${s.toplam ? fmt(s.toplam) : ''}</td></tr>`).join('');
  const bransRows = r.branslar.map(b => `<tr><td>${esc(b.ad)}</td><td>${b.kalem}</td><td style="text-align:right;">${b.toplam ? fmt(b.toplam) : ''}</td></tr>`).join('');
  const enCokRows = r.enCok.map(x => `<tr><td>${esc(x.m.tanim || '')}</td><td>${esc(x.m.tasinirKodu || '')}</td><td style="text-align:right;">${fmt(x.total)}</td></tr>`).join('');

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide" style="width:min(1100px,96vw);">
      <h3>📊 Rapor — ${esc(STATE.donem.ad || '')}</h3>
      <div class="hint">${esc(tarih)} · Bir malzeme birden fazla branşa bağlıysa branş toplamlarında her branşta sayılır.</div>
      <div class="rapor-grid">
        <div class="rapor-kart"><div class="sayi">${r.malzemeSayisi}</div><div class="etiket">Malzeme</div></div>
        <div class="rapor-kart"><div class="sayi">${r.kalem}</div><div class="etiket">Talepli kalem</div></div>
        <div class="rapor-kart"><div class="sayi">${fmt(r.toplam || 0)}</div><div class="etiket">Toplam miktar</div></div>
        <div class="rapor-kart"><div class="sayi">${r.svcStats.filter(s => s.toplam > 0).length}</div><div class="etiket">Talep giren servis</div></div>
      </div>
      <div class="rapor-section"><h4>Servisler</h4>
        <div class="modal-table-wrap"><table class="modal-table"><thead><tr><th>Servis</th><th>Kalem</th><th>Toplam</th></tr></thead><tbody>${svcRows || '<tr><td colspan="3">Kayıt yok</td></tr>'}</tbody></table></div>
      </div>
      <div class="rapor-section"><h4>Branşlar</h4>
        <div class="modal-table-wrap"><table class="modal-table"><thead><tr><th>Branş</th><th>Kalem</th><th>Toplam</th></tr></thead><tbody>${bransRows || '<tr><td colspan="3">Kayıt yok</td></tr>'}</tbody></table></div>
      </div>
      <div class="rapor-section"><h4>En Çok Talep Edilen 15 Malzeme</h4>
        <div class="modal-table-wrap"><table class="modal-table"><thead><tr><th>Malzeme</th><th>Taşınır Kodu</th><th>Toplam</th></tr></thead><tbody>${enCokRows || '<tr><td colspan="3">Kayıt yok</td></tr>'}</tbody></table></div>
      </div>
      <div class="actions" style="margin-top:12px;">
        <button class="btn btn-gray" id="raporKapat">Kapat</button>
        <button class="btn btn-green" id="raporExcel">⬇️ Excel</button>
        <button class="btn btn-orange" id="raporYazdir">🖨 Yazdır</button>
      </div>
    </div>
  </div>`;

  $('raporKapat').onclick = () => { root.innerHTML = ''; };
  $('raporYazdir').onclick = () => raporYazdir(r, tarih);
  $('raporExcel').onclick = async () => {
    if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
    const hazir = await ensureXlsx();
    if (!hazir) return alert('Excel kütüphanesi yüklenemedi.');
    const wb = XLSX.utils.book_new();
    const ozet = [
      ['Rapor', STATE.donem.ad || ''],
      ['Tarih', tarih],
      ['Malzeme', r.malzemeSayisi],
      ['Talepli kalem', r.kalem],
      ['Toplam miktar', r.toplam],
      ['Talep giren servis', r.svcStats.filter(s => s.toplam > 0).length]
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ozet), 'Özet');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Servis', 'Kalem', 'Toplam']].concat(r.svcStats.map(s => [s.name, s.kalem, s.toplam]))), 'Servisler');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Branş', 'Kalem', 'Toplam']].concat(r.branslar.map(b => [b.ad, b.kalem, b.toplam]))), 'Branşlar');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Malzeme', 'Taşınır Kodu', 'Toplam']].concat(r.enCok.map(x => [x.m.tanim || '', x.m.tasinirKodu || '', x.total]))), 'En Çok');
    xlsxKaydet(wb, `rapor-${dosyaAdiSlug(STATE.donem.ad)}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('Rapor indirildi');
  };
}

/* ---------------- İD eşleştirme ---------------- */

const idTasinirNormal = v => String(v === undefined || v === null ? '' : v)
  .replace(/\s/g, '').replace(/[./\\]/g, '_').trim();

async function openIdModal() {
  if (!STATE.donem) return toast('Önce bir dönem açın');
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-wide" style="width:min(1100px,96vw);">
      <h3>🔗 İD Eşleştirme</h3>
      <div class="hint">Stok döküm Excel'indeki <b>TAŞINIR KODU</b> + <b>İD</b> sütunlarını hafızaya alır; dönem malzemeleriyle eşleştirir.</div>
      <div class="row" style="margin-top:10px;">
        <label class="btn btn-sm btn-green" style="display:inline-block;">📂 Stok Excel
          <input type="file" id="idFile" accept=".xlsx,.xls,.csv" style="display:none;">
        </label>
        <button class="btn btn-sm btn-gray" id="idYenile">↻ Hafızayı Yükle</button>
        <button class="btn btn-sm btn-gray" id="idKapat">Kapat</button>
      </div>
      <div id="idDurum" class="id-durum"></div>
      <div id="idSonuc" class="modal-table-wrap" style="margin-top:10px;"></div>
      <div class="actions" style="margin-top:10px;">
        <button class="btn btn-green" id="idExcel" disabled>⬇️ İD Listesini Excel İndir</button>
      </div>
    </div>
  </div>`;

  let map = {};
  let satirlar = [];
  let acik = true;

  const ciz = () => {
    if (!acik) return;
    const durumEl = $('idDurum'), sonucEl = $('idSonuc'), excelEl = $('idExcel');
    if (!durumEl || !sonucEl) return;
    const mats = STATE.donem.materials || [];
    let eslesen = 0;
    satirlar = mats.map(m => {
      const kayit = map[idTasinirNormal(m.tasinirKodu)];
      if (kayit && kayit.id) eslesen++;
      return { m, id: kayit ? kayit.id : '' };
    });
    const eksik = mats.length - eslesen;
    durumEl.innerHTML = `<span class="badge">${Object.keys(map).length} hafıza kaydı</span>` +
      `<span class="badge" style="background:#dcfce7;color:#166534;">${eslesen} eşleşen</span>` +
      `<span class="badge" style="background:#fee2e2;color:#991b1b;">${eksik} eşleşmeyen</span>`;
    const ilk = satirlar.slice(0, 300);
    sonucEl.innerHTML = `<table class="modal-table"><thead><tr><th>Taşınır Kodu</th><th>Malzeme</th><th>İD</th></tr></thead><tbody>` +
      (ilk.length
        ? ilk.map(r => `<tr><td>${esc(r.m.tasinirKodu || '')}</td><td>${esc(r.m.tanim || '')}</td><td>${esc(r.id || '—')}</td></tr>`).join('')
        : '<tr><td colspan="3">Malzeme yok</td></tr>') +
      `</tbody></table>`;
    if (excelEl) excelEl.disabled = !satirlar.length;
  };

  const yukle = async () => {
    try {
      const h = await api.getStokHafiza();
      map = (h && h.map) || {};
    } catch (e) {
      toast('Hafıza yüklenemedi: ' + api.firebaseHata(e));
    } finally {
      ciz();
    }
  };

  $('idKapat').onclick = () => { acik = false; root.innerHTML = ''; };
  $('idYenile').onclick = yukle;

  $('idFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
    const hazir = await ensureXlsx();
    if (!hazir) {
      e.target.value = '';
      alert('Excel kütüphanesi yüklenemedi.');
      return;
    }
    const reader = new FileReader();
    reader.onload = async evt => {
      try {
        const wb = XLSX.read(new Uint8Array(evt.target.result), { type: 'array' });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
        if (!rows.length) { alert('Dosya boş görünüyor.'); return; }

        const keys = Object.keys(rows[0]);
        const bul = adlar => {
          for (const ad of adlar) {
            const sade = aramaNormal(ad).replace(/\s/g, '');
            const ham = keys.find(k => aramaNormal(k).replace(/\s/g, '') === sade);
            if (ham) return ham;
          }
          return null;
        };
        const tasKey = bul(['TAŞINIR KODU', 'Taşınır Kodu', 'Tasinir Kodu', 'TasinirKodu', 'Stok Kodu']);
        const idKey = bul(['İD', 'ID', 'Malzeme İD', 'Malzeme ID', 'Stok ID', 'Malzeme_Id']);
        if (!tasKey || !idKey) throw new Error('"TAŞINIR KODU" ve "İD" sütunları birlikte bulunamadı');

        const yeni = { ...map };
        let okuma = 0, atlanan = 0;
        for (const r of rows) {
          const tas = idTasinirNormal(r[tasKey]);
          const id = String(r[idKey] || '').replace(/\.0$/, '').trim();
          if (!tas || !id) { atlanan++; continue; }
          yeni[tas] = { id, kaynak: 'stok' };
          okuma++;
        }
        if (!okuma) throw new Error('Geçerli TAŞINIR KODU / İD satırı bulunamadı');

        await api.saveStokHafiza(yeni);
        map = yeni;
        ciz();
        api.logEkle('İD', 'Stok listesi yüklendi', file.name, `${okuma} satır, ${atlanan} boş`);
        toast(`${okuma} İD hafızaya alındı`);
      } catch (err) {
        alert('Stok listesi okunamadı: ' + (err && err.message ? err.message : err));
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsArrayBuffer(file);
  });

  $('idExcel').onclick = async () => {
    if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
    const hazir = await ensureXlsx();
    if (!hazir) return alert('Excel kütüphanesi yüklenemedi.');
    const aoa = [['Taşınır Kodu', 'Malzeme Tanımı', 'SUT Kodu', 'İD']];
    satirlar.forEach(r => aoa.push([r.m.tasinirKodu || '', r.m.tanim || '', r.m.sutKodu || '', r.id || '']));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'İD Listesi');
    xlsxKaydet(wb, `id-listesi-${dosyaAdiSlug(STATE.donem.ad)}-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast('İD listesi indirildi');
  };

  await yukle();
}

$('logBtn').onclick = () => openLogModal().catch(e => alert('Günlük açılamadı: ' + (e && e.message ? e.message : e)));

/* ---------------- Link dağıtım listesi (Excel) ---------------- */
// Servislere hangi linkin verildiğini tek belgede toplar: servis adı, geçerli
// olduğu listeler, tam adres, süre durumu. Kişiler ayrı sayfada.
// Sekme yapıştırması için düz metin sütunu da var.
function sureMetni(s) {
  const bas = String((s && s.baslangic) || '');
  const bit = String((s && s.bitis) || '');
  if (!bas && !bit) return 'Süresiz';
  const p = [];
  if (bas) p.push('Başlangıç: ' + fmtDt(bas));
  if (bit) p.push('Bitiş: ' + fmtDt(bit));
  const bm = bit ? new Date(bit).getTime() : null;
  if (bm && !isNaN(bm)) p.push(Date.now() > bm ? 'DOLDU' : 'Geçerli');
  return p.join(' · ');
}

function fmtDt(v) {
  const s = String(v || '');
  if (!s) return '';
  const d = new Date(s);
  if (isNaN(d.getTime())) return s;
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function donemAdi(id) {
  const d = (STATE.donemler || []).find(x => x.id === String(id));
  return d ? String(d.ad || d.id) : String(id);
}

async function linkListesiExcel() {
  if (linkListesiExcel._calisiyor) return;
  linkListesiExcel._calisiyor = true;
  const dugmeler = [$('linkListeBtn'), $('linkListeBtn2')].filter(Boolean);
  dugmeler.forEach(b => { b.disabled = true; });
  try {
    await linkListesiExcelGovde();
  } finally {
    linkListesiExcel._calisiyor = false;
    dugmeler.forEach(b => { b.disabled = false; });
  }
}

async function linkListesiExcelGovde() {
  if (!XLSX) toast('Excel kütüphanesi yükleniyor...');
  const hazir = await ensureXlsx();
  if (!hazir) return alert('Excel kütüphanesi yüklenemedi. Yerel kütüphane ve internet bağlantınızı kontrol edin.');

  toast('Servis ve kişi listeleri toplanıyor…');
  // Tüm dönemlerin servislerini topla (aynı token birden çok listede olabilir).
  const gorulen = new Set();
  const servisler = [];
  const kisiler = [];

  const donemIdleri = (STATE.donemler || []).map(d => d.id);
  for (const donemId of donemIdleri) {
    let liste = [];
    try {
      liste = (donemId === STATE.activeDonemId && STATE.donem && STATE.donem.services)
        ? STATE.donem.services
        : await api.listServices(donemId);
    } catch (e) { continue; }
    for (const s of liste) {
      const t = String(s.token || '');
      if (!t || gorulen.has(t)) continue;
      gorulen.add(t);
      (s.tip === 'kisi' ? kisiler : servisler).push(s);
    }
  }

  if (!servisler.length && !kisiler.length) return toast('Henüz servis linki yok');

  const tarih = new Date().toISOString().slice(0, 10);

  // ---- Sayfa 1: Servis linkleri
  const aoa = [[
    '#', 'Servis', 'Geçerli olduğu listeler', 'Link (tam adres)',
    'Kod', 'Geçerlilik', 'Durum'
  ]];
  servisler
    .slice()
    .sort((a, b) => TR_COLLATOR.compare(String(a.name || ''), String(b.name || '')))
    .forEach((s, i) => {
      const listeler = (Array.isArray(s.listeler) && s.listeler.length ? s.listeler : [STATE.activeDonemId])
        .map(donemAdi).join(' · ');
      const bit = String(s.bitis || '');
      const bm = bit ? new Date(bit).getTime() : null;
      aoa.push([
        i + 1,
        String(s.name || ''),
        listeler,
        serviceUrl(s.token),
        String(s.token),
        sureMetni(s),
        bm && !isNaN(bm) && Date.now() > bm ? 'Süre doldu' : 'Aktif'
      ]);
    });

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 5 }, { wch: 26 }, { wch: 34 }, { wch: 62 }, { wch: 26 }, { wch: 34 }, { wch: 12 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Servis Linkleri');

  // ---- Sayfa 2: Kişiler (genel linkten eklenenler)
  if (kisiler.length) {
    const ka = [['#', 'Ad Soyad', 'Ünvan', 'Branş', 'Birim', 'Link (tam adres)', 'Kod', 'Durum']];
    kisiler
      .slice()
      .sort((a, b) => TR_COLLATOR.compare(String(a.name || ''), String(b.name || '')))
      .forEach((k, i) => {
        const kisi = k.kisi || {};
        ka.push([
          i + 1,
          String(k.name || ''),
          String(kisi.unvan || ''),
          String(kisi.brans || ''),
          String(kisi.birim || ''),
          serviceUrl(k.token),
          String(k.token),
          k.aktif === false ? 'Pasif' : 'Aktif'
        ]);
      });
    const kw = XLSX.utils.aoa_to_sheet(ka);
    kw['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 16 }, { wch: 20 }, { wch: 20 }, { wch: 62 }, { wch: 26 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(wb, kw, 'Kişiler');
  }

  // ---- Sayfa 3: Genel (kişi) linkleri
  try {
    const linkler = await api.listGenelLinkler();
    if (linkler && linkler.length) {
      const ga = [['#', 'Link adı', 'Birim', 'Kişi', 'Listeler', 'Link (tam adres)', 'Geçerlilik', 'PIN']];
      linkler.forEach((l, i) => {
        const kisiSayisi = Object.keys(l.kisiler || {}).length;
        ga.push([
          i + 1,
          String(l.ad || ''),
          String(l.birim || ''),
          kisiSayisi,
          (l.donemler || []).map(donemAdi).join(' · '),
          genelUrl(l.kod),
          sureMetni({ baslangic: dtYerel(l.baslangic), bitis: dtYerel(l.bitis) }),
          l.pin ? 'Var (' + String(l.pin).replace(/./g, '•') + ')' : 'Yok'
        ]);
      });
      const gw = XLSX.utils.aoa_to_sheet(ga);
      gw['!cols'] = [{ wch: 5 }, { wch: 30 }, { wch: 20 }, { wch: 7 }, { wch: 34 }, { wch: 56 }, { wch: 34 }, { wch: 14 }];
      XLSX.utils.book_append_sheet(wb, gw, 'Genel Linkler');
    }
  } catch (e) { /* genel link yoksa sayfa eklenmez */ }

  // ---- Sayfa 4: Kullanım notu
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['Link Dağıtım Listesi'],
    ['Oluşturulma', fmtDt(new Date().toISOString())],
    ['Adres tabanı', String(PORTAL_BASE_URL || location.origin)],
    ['Servis sayısı', servisler.length],
    ['Kişi sayısı', kisiler.length],
    [],
    ['Nasıl kullanılır?'],
    ['1) "Link (tam adres)" sütununu kopyalayıp ilgili servise gönderin.'],
    ['2) Servis linki, geçerli olduğu tüm listelerde çalışır; servis girişte listeyi kendisi seçer.'],
    ['3) Bu adres yalnızca kurum ağında açılır (sunucu bilgisayar açık olmalı).'],
    ['4) Sunucu IP adresi değişirse linkler değişir — yeni listeyi indirin.'],
    ['5) "Durum" sütunu süresi dolmuş linkleri gösterir (DOLDU).']
  ]), 'Nasıl Kullanılır');

  xlsxKaydet(wb, `link-listesi-${tarih}.xlsx`);
  toast(`${servisler.length} servis · ${kisiler.length} kişi dışa aktarıldı`);
}

const linkListeBtn = $('linkListeBtn');
if (linkListeBtn) linkListeBtn.onclick = () => linkListesiExcel().catch(e => alert('Liste oluşturulamadı: ' + ((e && e.message) || e)));
const linkListeBtn2 = $('linkListeBtn2');
if (linkListeBtn2) linkListeBtn2.onclick = () => linkListesiExcel().catch(e => alert('Liste oluşturulamadı: ' + ((e && e.message) || e)));

// Şartnameler ayrı ekran: üst çubuk düğmesi + sol menüdeki kısa yol.
const sartBtn = $('sartBtn');
if (sartBtn) sartBtn.onclick = () => sartModalAc();
const sartAcBtn = $('sartAcBtn');
if (sartAcBtn) sartAcBtn.onclick = () => sartModalAc();
const sartKapatBtn = $('sartModalKapat');
if (sartKapatBtn) sartKapatBtn.onclick = () => sartModalKapat();
const sartModalEl = $('sartModal');
if (sartModalEl) {
  // Arka plana tıklayınca kapan (içeriğe tıklama kapatmaz).
  sartModalEl.addEventListener('click', e => { if (e.target === sartModalEl) sartModalKapat(); });
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && sartModalAcik()) sartModalKapat();
});
$('raporBtn').onclick = () => openRaporModal().catch(e => alert('Rapor açılamadı: ' + (e && e.message ? e.message : e)));
$('idBtn').onclick = () => openIdModal().catch(e => alert('İD eşleştirme açılamadı: ' + (e && e.message ? e.message : e)));

/* ---------------- Excel yükleme ---------------- */

$('fileInput').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  if (!STATE.activeDonemId) { e.target.value = ''; return toast('Önce soldan bir dönem açın'); }

  const input = e.target;
  $('dataStatus').textContent = 'Excel kütüphanesi yükleniyor...';
  const hazir = await ensureXlsx();
  if (!hazir) {
    input.value = '';
    $('dataStatus').textContent = 'Kütüphane yüklenemedi';
    alert('Excel kütüphanesi yüklenemedi. Yerel kütüphane ve internet bağlantınızı kontrol edin.');
    return;
  }

  $('dataStatus').textContent = 'Okunuyor...';

  const reader = new FileReader();
  reader.onload = async evt => {
    try {
      const wb = XLSX.read(new Uint8Array(evt.target.result), { type: 'array' });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });

      if (rows.length === 0) {
        alert('Excel dosyası boş görünüyor.');
        $('dataStatus').textContent = 'Boş dosya';
        return;
      }

      // Sütun adları büyük/küçük harf ve Türkçe karakter farkı gözetmeden eşlenir
      // (ör. "TAŞINIR KODU", "TasinirKodu", "MALZEME TANIMI" de bulunur).
      const kolonSade = new Map();
      const sutunAdlari = new Map();
      for (const r of rows) {
        for (const k of Object.keys(r)) {
          if (!kolonSade.has(k)) kolonSade.set(k, aramaNormal(k).replace(/\s/g, ''));
          const sade = kolonSade.get(k);
          if (!sutunAdlari.has(sade)) sutunAdlari.set(sade, k);
        }
      }

      const alanlar = {
        tanim: ['Malzeme Tanımı', 'Malzeme Adı', 'Malzeme', 'Malzeme Adi'],
        tasinir: ['Taşınır Kodu', 'TaşınırKodu', 'Tasinir Kodu', 'TasinirKodu'],
        sut: ['SutKodu', 'SUT Kodu', 'Sut Kodu', 'SUTKodu'],
        smt: ['Teknik Şartname Kodu', 'SMT Kodu', 'SMTKodu', 'SMT'],
        kat: ['Kategori Adı', 'Branş', 'Brans', 'Kategori']
      };
      Object.keys(alanlar).forEach(k => {
        alanlar[k] = alanlar[k].map(v => aramaNormal(v).replace(/\s/g, ''));
      });

      const getVal = (r, sadeKeys) => {
        for (const sade of sadeKeys) {
          const ham = sutunAdlari.get(sade);
          if (ham && r[ham] !== undefined && r[ham] !== '') return String(r[ham]).trim();
        }
        return '';
      };

      const materials = [];
      const materialMap = new Map();
      const bransSet = new Set();

      for (const r of rows) {
        const tanim = getVal(r, alanlar.tanim);
        const tasinir = getVal(r, alanlar.tasinir);
        const sut = getVal(r, alanlar.sut);
        const smt = getVal(r, alanlar.smt);
        const kat = getVal(r, alanlar.kat);

        if (!tanim && !tasinir) continue;

        const key = tasinir || sut;
        if (!key) continue;

        const mevcut = materialMap.get(key);
        if (!mevcut) {
          const m = {
            key, sutKodu: sut, tasinirKodu: tasinir, tanim,
            branslar: kat ? [kat] : [], smtKodu: smt
          };
          materialMap.set(key, m);
          materials.push(m);
        } else if (kat && !mevcut.branslar.includes(kat)) {
          mevcut.branslar.push(kat);
        }

        if (kat) bransSet.add(kat);
      }

      if (materials.length === 0) {
        alert("Excel'de uygun sütunlar bulunamadı.\nLütfen 'Malzeme Tanımı' ve 'Taşınır Kodu' sütunlarının olduğundan emin olun.");
        $('dataStatus').textContent = 'Sütun hatası';
        return;
      }

      const branslar = Array.from(bransSet);
      $('dataStatus').textContent = `${materials.length} kaydediliyor...`;

      const res = await api.saveMaterials(STATE.activeDonemId, materials, branslar, { name: file.name });

      if (res && res.skipped) {
        alert(`${res.skipped} satır atlandı: Taşınır/SUT kodu boş veya "/" içeriyor.`);
      }
      toast('Excel başarıyla yüklendi!');
      $('dataStatus').textContent = `✅ ${(res && res.count) || materials.length} malzeme`;
      await openDonem(STATE.activeDonemId);
      await loadDonemler();
    } catch (err) {
      alert('Excel yüklenemedi: ' + err.message);
      $('dataStatus').textContent = 'Kayıt hatası';
    } finally {
      input.value = '';
    }
  };
  reader.readAsArrayBuffer(file);
});

/* ---------------- Şartnameler ---------------- */

function fmtBytes(b) {
  const n = Number(b) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return Math.round(n / 1024) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

const SART_KURAL_METNI = [
  'match /sartnameler/{smtKodu} {',
  '  allow get: if true;',
  '  allow list: if isAdmin();',
  '  allow write: if isAdmin();',
  '',
  '  match /parcalar/{parca} {',
  '    allow read: if true;',
  '    allow write: if isAdmin();',
  '  }',
  '}'
].join('\n');

function projeId() {
  return String((firebaseConfig && firebaseConfig.projectId) || '').trim();
}

function kurallarUrl() {
  const id = projeId();
  return id ? `https://console.firebase.google.com/project/${id}/firestore/rules` : 'https://console.firebase.google.com/';
}

let sartCache = [];
let sartListeHatasi = null;
// Sol menüyü şişirmemek için ilk bu kadar şartname satırı çizilir.
const SART_ILK_ADET = 100;
let sartHepsiGosterilsin = false;
let sartAramaMetni = '';

const SART_CACHE_KEY = 'dmo.sart.cache';

// Son başarılı liste tarayıcıda saklanır: ağ/kota hatasında panel boş kalmaz.
function sartCacheOku() {
  try {
    const raw = localStorage.getItem(SART_CACHE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) { return []; }
}

// Şartname ekranı ayrı bir pencerede: durum satırı ve sayaç oraya yazılır,
// sol menüdeki özet satır da güncel kalır.
function sartDurumEl() { return $('sartStatus2') || $('sartStatus'); }

function sartDurumYaz(metin) {
  ['sartStatus2', 'sartStatus'].forEach(id => {
    const e = $(id);
    if (e) e.textContent = metin || '';
  });
}

function sartSayacYaz(n) {
  const deger = String(n);
  ['sartBadgeTop', 'sartModalBadge', 'sartCountBadge'].forEach(id => {
    const e = $(id);
    if (e) e.textContent = deger;
  });
}

/* ---------------- Şartname ekranı (ayrı pencere) ---------------- */
// Liste sol menüde sürekli durmadığı için menü kaydırması etkilenmez;
// 500+ dosya yalnızca bu ekran açıldığında çizilir.

function sartModalAcik() {
  const m = $('sartModal');
  return !!m && !m.classList.contains('hidden');
}

function sartModalAc() {
  const m = $('sartModal');
  if (!m) return;
  m.classList.remove('hidden');
  document.body.classList.add('sart-acik');
  renderSartList(); // ağdan tazeler, sayaç + durum yazar
}

function sartModalKapat() {
  const m = $('sartModal');
  if (!m) return;
  m.classList.add('hidden');
  document.body.classList.remove('sart-acik');
}

async function renderSartList(opts = {}) {
  const el = $('sartList');
  if (!el) return;

  // Yeniden çizim (arama / "tümünü göster") sırasında ağdan tekrar okumayız.
  if (!opts.onbellekten) {
    el.innerHTML = '<div class="hint">Yükleniyor...</div>';

    try {
      sartCache = await api.listSartnameler();
      sartListeHatasi = null;
      try { localStorage.setItem(SART_CACHE_KEY, JSON.stringify(sartCache)); } catch (e) { /* yoksay */ }
    } catch (e) {
      sartListeHatasi = api.firebaseHata(e);
      sartCache = sartCacheOku(); // son bilinen liste
    }
  }

  sartSayacYaz(sartCache.length ? sartCache.length : (sartListeHatasi ? '—' : 0));

  if (!sartCache.length) {
    sartDurumYaz(sartListeHatasi ? 'Liste alınamadı' : '0 dosya');
    el.innerHTML = sartListeHatasi
      ? sartHataKutusu(sartListeHatasi)
      : '<div class="hint">Henüz şartname yok.</div>';
    sartHataBagla(el);
    return;
  }

  const depo = api.tahminiDepolama(sartCache);
  const total = depo.ham;
  const yuzde = depo.oran < 0.001 ? '0'
    : (depo.oran < 0.1 ? (depo.oran * 100).toFixed(1) : String(Math.round(depo.oran * 100)));

  const yuklu = new Set(sartCache.map(s => kodNormal(s.smtKodu)));
  const donemKodlar = Array.from(new Set(((STATE.donem && STATE.donem.materials) || [])
    .map(m => String(m.smtKodu || '').trim())
    .filter(Boolean))).sort((a, b) => a.localeCompare(b, 'tr', { numeric: true }));
  const eksik = donemKodlar.filter(k => !yuklu.has(kodNormal(k)));

  const statusEl = sartDurumEl();
  const durumMetni = dosyaModu
    ? `${sartCache.length} dosya · ${fmtBytes(total)}` + (eksik.length ? ` · ${eksik.length} kod eksik` : '')
    : `${sartCache.length} dosya · ${fmtBytes(total)} · %${yuzde} kota` + (eksik.length ? ` · ${eksik.length} kod eksik` : '');
  sartDurumYaz(durumMetni);

  const ipucu = [];
  if (sartListeHatasi) ipucu.push('Liste yenilenemedi (son bilinen liste gösteriliyor):\n' + sartListeHatasi);
  if (eksik.length) ipucu.push('Şartnamesi olmayan kodlar:\n' + eksik.join(', '));
  ipucu.push(dosyaModu
    ? (`Toplam şartname boyutu: ${fmtBytes(total)}\n` +
       'Dosyalar sunucu bilgisayardaki veri klasöründe gerçek dosya olarak saklanır;\n' +
       'yer sınırı disk kapasitesidir. Yedek almak için veri klasörünü kopyalayın.')
    : (`Firestore doluluk: ${fmtBytes(depo.dolu)} / 1 GB (%${yuzde})\n` +
       `Kalan alan: ${fmtBytes(depo.kalan)}\n` +
       '(base64 nedeniyle dosya boyutunun ~1,33 katı yazılır)'));
  if (statusEl) {
    statusEl.title = ipucu.join('\n\n');
    statusEl.style.color = (!dosyaModu && depo.oran >= 0.9) ? '#b91c1c' : ((!dosyaModu && depo.oran >= 0.7) ? '#b45309' : '');
  }

  if (!dosyaModu && depo.oran >= 0.7 && !renderSartList._uyardi) {
    renderSartList._uyardi = true;
    toast(`Depolama %${yuzde} dolu — ${fmtBytes(depo.kalan)} kaldı`);
  }

  const uyariBandi = sartListeHatasi
    ? `<div class="sart-error" style="margin-bottom:8px;">
         <b>Liste yenilenemedi</b> — son bilinen liste gösteriliyor.
         <div class="hint" style="margin:4px 0 8px; white-space:pre-line;">${esc(sartListeHatasi)}</div>
         <button class="btn btn-sm" id="sartRetry">↻ Tekrar Dene</button>
       </div>`
    : '';

  const aramaKutusu = sartCache.length > 12
    ? '<input type="text" id="sartAra" placeholder="🔍 dosya ara..." style="width:100%; margin-bottom:6px;">'
    : '';

  const aracCubugu = `<div class="sart-tools">
    <label class="sart-all"><input type="checkbox" id="sartHepsi"> <span>Tümü</span></label>
    <button class="btn btn-sm btn-red" id="sartSecSil" disabled>🗑 Seçilenleri Sil</button>
    <button class="btn btn-sm btn-gray" id="sartTumSil" title="Bu dönemdeki tüm şartname dosyalarını sil">Tümünü Sil</button>
    <span class="hint" id="sartSecSayi" style="font-size:10.5px;"></span>
  </div>`;

  // 500+ şartname olabiliyor: sol menüyü şişirmemek için ilk 100 satır çizilir.
  // Arama yapılınca veya "Tümünü göster"e basılınca hepsi çizilir.
  const goster = (!sartHepsiGosterilsin && sartCache.length > SART_ILK_ADET)
    ? sartCache.slice(0, SART_ILK_ADET)
    : sartCache;

  el.innerHTML = uyariBandi + aramaKutusu + aracCubugu + goster.map(s => `
    <div class="svc-list-item" data-sartkayit="${esc(aramaNormal(s.smtKodu))}" data-kod="${esc(s.smtKodu)}">
      <input type="checkbox" class="sart-sec" data-kod="${esc(s.smtKodu)}" title="Seç">
      <span class="name" title="${esc(s.fileName || '')}">${esc(s.smtKodu)}</span>
      <span class="hint" style="font-size:10.5px; white-space:nowrap;">${fmtBytes(s.size)}</span>
      <button class="btn btn-sm btn-gray" data-sartopen="${esc(s.smtKodu)}" title="Aç">📄</button>
      <button class="btn btn-sm btn-red" data-sartdel="${esc(s.smtKodu)}" title="Sil">🗑</button>
    </div>`).join('') +
    (goster.length < sartCache.length
      ? `<button class="btn btn-sm btn-gray" id="sartDahaFazla" style="width:100%; margin-top:4px;"
           title="Kalan dosyaları da listeye ekler">＋ Tümünü göster (${sartCache.length} dosya · ${goster.length} gösteriliyor)</button>`
      : '') +
    eksikUyarisi(eksik, donemKodlar.length);

  const dahaFazla = $('sartDahaFazla');
  if (dahaFazla) {
    dahaFazla.onclick = () => { sartHepsiGosterilsin = true; renderSartList({ onbellekten: true }); };
  }

  const rb = $('sartRetry');
  if (rb) rb.onclick = () => renderSartList();

  const ara = $('sartAra');
  if (ara) {
    const uygula = () => {
      const q = aramaNormal(ara.value);
      sartAramaMetni = ara.value;
      el.querySelectorAll('[data-sartkayit]').forEach(row => {
        row.style.display = !q || row.dataset.sartkayit.indexOf(q) !== -1 ? '' : 'none';
      });
      const df = $('sartDahaFazla');
      if (df) df.style.display = q ? 'none' : '';
    };
    ara.value = sartAramaMetni || '';
    ara.oninput = () => {
      // Kısaltılmış listede arama yapılıyorsa tüm dosyalar çizilir ki
      // arama tüm şartnameleri kapsasın. Metin önce kaydedilir; yeniden
      // çizimden sonra kutuya geri yazılıp filtre uygulanır.
      if (!sartHepsiGosterilsin && sartCache.length > SART_ILK_ADET && aramaNormal(ara.value)) {
        sartAramaMetni = ara.value;
        sartHepsiGosterilsin = true;
        renderSartList({ onbellekten: true });
        return;
      }
      uygula();
    };
    if (sartAramaMetni) uygula();
  }

  el.querySelectorAll('[data-sartopen]').forEach(b => { b.onclick = () => sartnameAc(b.dataset.sartopen); });
  el.querySelectorAll('[data-sartdel]').forEach(b => { b.onclick = () => sartnameSil(b.dataset.sartdel); });
  baglaEksikKodlar(el);
  sartSecimBagla(el);
}

// Seçim kutuları: sayaç + "Tümü" + toplu silme
function sartSecimBagla(el) {
  const hepsi = $('sartHepsi');
  const secBtn = $('sartSecSil');
  const tumBtn = $('sartTumSil');
  const sayi = $('sartSecSayi');
  const kutular = () => Array.from(el.querySelectorAll('.sart-sec'));

  const secilenler = () => kutular().filter(k => k.checked).map(k => k.dataset.kod);

  const guncelle = () => {
    const n = secilenler().length;
    const toplam = kutular().length;
    if (secBtn) {
      secBtn.disabled = n === 0;
      secBtn.textContent = n ? `🗑 Seçilenleri Sil (${n})` : '🗑 Seçilenleri Sil';
    }
    if (sayi) sayi.textContent = n ? `${n} / ${toplam} seçili` : '';
    if (hepsi) {
      hepsi.checked = toplam > 0 && n === toplam;
      hepsi.indeterminate = n > 0 && n < toplam;
    }
  };

  kutular().forEach(k => { k.onchange = guncelle; });

  if (hepsi) {
    hepsi.onchange = () => {
      kutular().forEach(k => {
        // yalnızca görünür (filtrelenmiş) satırları seç
        const satir = k.closest('.svc-list-item');
        if (satir && satir.style.display === 'none') return;
        k.checked = hepsi.checked;
      });
      guncelle();
    };
  }

  if (secBtn) secBtn.onclick = () => sartlariSil(secilenler());

  if (tumBtn) {
    tumBtn.onclick = () => {
      const kodlar = kutular().map(k => k.dataset.kod);
      sartlariSil(kodlar, true);
    };
  }

  guncelle();
}

// Yetki hatasında: kuralları kopyala + konsolu aç düğmeleri
function sartHataKutusu(mesaj) {
  const yetki = /yetki|permission-denied/i.test(mesaj);
  return `<div class="sart-error">
    <b>Şartnameler yüklenemedi / listelenemedi</b>
    <div class="hint" style="margin:4px 0 8px; white-space:pre-line;">${esc(mesaj)}</div>
    <div class="row" style="gap:6px;">
      <button class="btn btn-sm" id="sartRetry">↻ Tekrar Dene</button>
      ${yetki ? '<button class="btn btn-sm btn-orange" id="sartKuralKopyala">📋 Kural metnini kopyala</button>' : ''}
      ${yetki ? '<a class="btn btn-sm btn-gray" id="sartKonsol" target="_blank" rel="noopener" href="' + esc(kurallarUrl()) + '">🔗 Firebase Kuralları</a>' : ''}
    </div>
    ${yetki ? '<div class="small-note" style="margin-top:6px;">Firestore → Kurallar: <b>sartnameler</b> bloğunu ekleyip <b>Yayınla</b> düğmesine basın.</div>' : ''}
  </div>`;
}

function sartHataBagla(el) {
  const rb = $('sartRetry');
  if (rb) rb.onclick = () => renderSartList();

  const kb = $('sartKuralKopyala');
  if (kb) {
    kb.onclick = async () => {
      const ok = await copyText(SART_KURAL_METNI);
      toast(ok ? 'Kural metni kopyalandı — Firestore → Kurallar bölümüne yapıştırın' : 'Kopyalanamadı');
    };
  }
}

// Eksik kodları tıklanabilir etiket olarak gösterir (tıklayınca koda yazılır)
function eksikUyarisi(eksik, toplam) {
  if (!eksik.length) {
    return toplam ? '<div class="small-note" style="color:#15803d;">✔ Tüm SMT kodlarının şartnamesi var.</div>' : '';
  }
  const ilk = eksik.slice(0, 6);
  const kalan = eksik.length - ilk.length;
  return `<div class="sart-missing">
    <div class="small-note" style="margin-bottom:4px;">Şartnamesi olmayan ${eksik.length} kod:</div>
    ${ilk.map(k => `<button class="sart-chip" data-kod="${esc(k)}">${esc(k)}</button>`).join('')}
    ${kalan > 0 ? `<span class="small-note">+${kalan}</span>` : ''}
  </div>`;
}

function baglaEksikKodlar(el) {
  el.querySelectorAll('.sart-chip').forEach(b => {
    b.onclick = () => {
      const input = $('sartKod');
      if (!input) return;
      input.value = b.dataset.kod;
      input.focus();
      input.select();
      toast('Kod seçildi — dosya seçin veya kodu elle girin');
    };
  });
}

/* ---- Şartname yükleme (dosya / klasör / sürükle-bırak) ---- */

const SART_UZANTI = /\.(docx?|pdf|png|jpe?g|gif|webp)$/i;

// Word kilit dosyaları, sistem dosyaları ve desteklenmeyen uzantılar atlanır
function sartDesteklenir(name) {
  const base = String(name || '').split(/[\\/]/).pop();
  if (!base) return false;
  if (base.startsWith('~$')) return false;
  if (/^(thumbs\.db|desktop\.ini|\.ds_store)$/i.test(base)) return false;
  if (/^\./.test(base)) return false;
  return SART_UZANTI.test(base);
}

// "SMT001", "SMT1", "SMT-1", "smt 1" aynı kod sayılır.
function kodNormal(v) {
  return String(v === undefined || v === null ? '' : v)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9ÇĞİÖŞÜ]/g, '')   // ayraçları (- _ boşluk .) at
    .replace(/^([A-ZÇĞİÖŞÜ]+)0+(\d)/, '$1$2');
}

// Dosya adından bulunan kodu, dönemde varsa Excel'deki yazımına çevirir;
// böylece portal (malzemenin SMT koduyla arar) dosyayı bulur.
function kanonikKod(kod, known) {
  const hedef = kodNormal(kod);
  const eslesen = (known || []).find(k => kodNormal(k) === hedef);
  if (eslesen) return eslesen;
  // Dönemde yoksa ayraçları atıp kompakt yaz: "SMT-1500" -> "SMT1500"
  return String(kod || '').trim().toUpperCase().replace(/[-_\s.]+/g, '');
}

function sartKodlari() {
  return Array.from(new Set(
    ((STATE.donem && STATE.donem.materials) || [])
      .map(m => String(m.smtKodu || '').trim())
      .filter(Boolean)
  ));
}

async function sartlariYukle(fileList) {
  const files = Array.from(fileList || []).filter(f => f && f.name);
  if (!files.length) return;

  const manual = ($('sartKod').value || '').trim();
  const tekDosya = files.length === 1;
  const known = sartKodlari();

  const atlaAyni = !!($('sartAyniAtla') && $('sartAyniAtla').checked);

  // Mevcut kayıtlar (kod -> meta). Paneldeki liste: ek okuma yapılmaz.
  const mevcut = new Map();
  (sartCache || []).forEach(s => mevcut.set(kodNormal(s.smtKodu), s));

  const hazir = [];        // { file, code }
  const ayni = [];         // değişmemiş → atlandı
  const atlanan = [];      // desteklenmeyen uzantı
  const kodsuz = [];       // dosya adından kod bulunamadı
  const cakisan = [];      // aynı kod birden fazla dosyada
  const kodHaritasi = new Map();

  for (const f of files) {
    if (!sartDesteklenir(f.name)) { atlanan.push(f.name); continue; }

    // 1) Dosya adı → 2) klasör adları (SMT1044/derin cerrahi.docx) → 3) tahmin
    const ham = (tekDosya && manual) ? manual : sartKodunuBul(f, known);
    if (!ham) { kodsuz.push(dosyaYolu(f)); continue; }
    const code = kanonikKod(ham, known);

    const anahtar = kodNormal(code);
    if (kodHaritasi.has(anahtar)) {
      cakisan.push(`${code}: ${kodHaritasi.get(anahtar)} + ${dosyaYolu(f)}`);
      continue;
    }
    kodHaritasi.set(anahtar, f.name);

    // Aynı ad + boyut + tarih → zaten yüklü, tekrar yazma
    if (atlaAyni && api.ayniDosyaMi(mevcut.get(anahtar), f)) {
      ayni.push(code);
      continue;
    }
    hazir.push({ file: f, code });
  }

  if (!hazir.length) {
    await renderSartList();
    sartDurumYaz(ayni.length
      ? `${ayni.length} dosya zaten güncel — yüklenecek yenisi yok`
      : 'Yüklenecek uygun dosya yok');
    if (ayni.length) toast(`${ayni.length} dosya zaten güncel, hiçbiri yeniden yazılmadı`);
    const msj = [];
    if (kodsuz.length) msj.push(`Kod bulunamadı (${kodsuz.length}):\n` + kodsuz.slice(0, 10).join('\n') +
      (kodsuz.length > 10 ? `\n… +${kodsuz.length - 10}` : ''));
    if (atlanan.length) msj.push(`Desteklenmeyen dosya atlandı: ${atlanan.length}`);
    if (msj.length) alert(msj.join('\n\n'));
    return;
  }

  const toplam = hazir.length;
  const hatalar = [];
  let ok = 0;
  let sira = 0;
  let kotaDurdu = false;

  const durum = extra => {
    sartDurumYaz(`${Math.min(sira, toplam)}/${toplam}` + (extra ? ` · ${extra}` : ''));
  };
  durum('başladı');

  // Aynı anda en fazla 3 dosya: 400+ dosyalık klasörlerde ~3 kat hızlı,
  // kota yine kontrollü. Kota dolarsa kalan dosyalar denenmez.
  const isci = async () => {
    while (sira < toplam && !kotaDurdu) {
      const i = sira++;
      const { file, code } = hazir[i];
      durum(code);
      try {
        const res = await api.uploadSartname(code, file, (done, total) => {
          if (total > 1) durum(`${code} · ${done}/${total}`);
        }, { skipIfSame: atlaAyni });
        if (res && res.skipped) ayni.push(code);
        else ok++;
      } catch (err) {
        const mesaj = api.firebaseHata(err);
        hatalar.push(`${code} (${file.name}): ${mesaj}`);
        // Kota veya yetki hatası: kalan yüzlerce dosyayı denemek anlamsız
        if (/kota|quota|yetki|permission-denied/i.test(mesaj)) kotaDurdu = true;
      }
      durum(code);
    }
  };

  await Promise.all(Array.from({ length: Math.min(3, toplam) }, isci));

  if (tekDosya && manual) $('sartKod').value = '';

  await renderSartList(); // durum satırını (dosya/boyut/kota) tazeler

  const ozetParcalari = [];
  if (ok) ozetParcalari.push(`${ok} yüklendi`);
  if (ayni.length) ozetParcalari.push(`${ayni.length} değişmedi (atlandı)`);
  sartDurumYaz(`${sartCache.length} dosya · ${fmtBytes(api.tahminiDepolama(sartCache).ham)} · ${ozetParcalari.join(' · ')}`);

  if (ok) toast(`${ok} yeni/güncel şartname yazıldı` + (ayni.length ? `, ${ayni.length} değişmedi` : ''));

  const ozet = [];
  const yetkiVar = hatalar.some(h => /yetki|permission-denied/i.test(h));

  if (kotaDurdu && yetkiVar) {
    ozet.push('Yükleme durduruldu — Firestore yazma izni yok.\n\n' + hatalar[0] +
      `\n\n(${toplam} dosyadan ${ok} tanesi yüklendi, kalanı denenmedi.)`);
  } else if (kotaDurdu) {
    ozet.push('Günlük ücretsiz kota doldu — kalan dosyalar yüklenmedi.\n' +
      'Kota yarın (Pasifik saati 00:00) sıfırlanır; daha önce yüklenen dosyalar silinmedi.');
  } else if (hatalar.length) {
    ozet.push(`Yüklenemeyen (${hatalar.length}):\n` + hatalar.slice(0, 5).join('\n') +
      (hatalar.length > 5 ? `\n… +${hatalar.length - 5}` : ''));
  }
  if (kodsuz.length) ozet.push(`Kod bulunamadı (${kodsuz.length}):\n` + kodsuz.slice(0, 10).join('\n'));
  if (cakisan.length) ozet.push(`Aynı kod, yalnızca ilki yüklendi (${cakisan.length}):\n` + cakisan.slice(0, 10).join('\n'));
  if (atlanan.length) ozet.push(`Desteklenmeyen dosya atlandı: ${atlanan.length}`);
  if (ozet.length) alert(ozet.join('\n\n'));
}

$('sartFileInput').addEventListener('change', async e => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  await sartlariYukle(files);
});

$('sartFolderInput').addEventListener('change', async e => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  await sartlariYukle(files);
});

/* ---- Sürükle-bırak (klasörler dahil) ---- */
// Sürükle-bırakta tarayıcı webkitRelativePath vermez; klasör yolunu
// dosyaya __yol olarak yazıyoruz ki "SMT1044/derin cerrahi.docx" düzeni çalışsın.
function dosyaGezin(entry, out, depth, ustYol) {
  if (!entry || depth > 12) return Promise.resolve();
  const yol = ustYol ? ustYol + '/' + entry.name : entry.name;

  if (entry.isFile) {
    return new Promise(resolve => {
      entry.file(f => {
        try { f.__yol = yol; } catch (e) { /* dondurulmuş File nesnesi */ }
        out.push(f);
        resolve();
      }, () => resolve());
    });
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const hepsi = [];
    const oku = () => new Promise(resolve => {
      reader.readEntries(batch => {
        if (!batch.length) return resolve();
        hepsi.push(...batch);
        resolve(oku());
      }, () => resolve());
    });
    return oku().then(() => Promise.all(hepsi.map(e => dosyaGezin(e, out, depth + 1, yol))));
  }
  return Promise.resolve();
}

async function birakilanDosyalar(dt) {
  const out = [];
  const items = Array.from((dt && dt.items) || []);

  const entries = items
    .map(it => (it.kind === 'file' && typeof it.webkitGetAsEntry === 'function') ? it.webkitGetAsEntry() : null)
    .filter(Boolean);

  if (entries.length) {
    await Promise.all(entries.map(en => dosyaGezin(en, out, 0)));
    return out;
  }
  return Array.from((dt && dt.files) || []);
}

function dropHazirla() {
  const zone = $('sartDrop');
  if (!zone) return;

  let sayac = 0;
  const gir = e => {
    if (!e.dataTransfer || Array.from(e.dataTransfer.types || []).indexOf('Files') === -1) return;
    e.preventDefault();
    sayac++;
    zone.classList.add('drag-over');
  };
  const cik = e => {
    if (e) e.preventDefault();
    sayac = Math.max(0, sayac - 1);
    if (!sayac) zone.classList.remove('drag-over');
  };

  zone.addEventListener('dragenter', gir);
  zone.addEventListener('dragover', e => { if (Array.from(e.dataTransfer.types || []).indexOf('Files') !== -1) e.preventDefault(); });
  zone.addEventListener('dragleave', cik);
  zone.addEventListener('drop', async e => {
    e.preventDefault();
    sayac = 0;
    zone.classList.remove('drag-over');
    if (!STATE.activeDonemId) return toast('Önce soldan bir dönem açın');
    sartDurumYaz('Dosyalar okunuyor…');
    const files = await birakilanDosyalar(e.dataTransfer);
    await sartlariYukle(files);
  });

  // Sayfanın başka yerine bırakılınca tarayıcı dosyayı açmasın
  window.addEventListener('dragover', e => {
    if (Array.from(e.dataTransfer && e.dataTransfer.types || []).indexOf('Files') !== -1) e.preventDefault();
  });
  window.addEventListener('drop', e => {
    if (Array.from(e.dataTransfer && e.dataTransfer.types || []).indexOf('Files') !== -1) e.preventDefault();
  });
}

dropHazirla();

async function sartnameAc(smtKodu) {
  if (!smtKodu) return;

  let res = null;
  try { res = await api.readSartname(smtKodu); } catch (e) { res = null; }
  if (!res) {
    alert('Şartname bulunamadı: ' + smtKodu + '\n(4 · Şartnameler bölümünden yükleyin.)');
    return;
  }

  const type = String(res.meta.contentType || '').toLowerCase();
  const name = String(res.meta.fileName || '').toLowerCase();
  const gorunur = type === 'application/pdf' || type.indexOf('image/') === 0 ||
    /\.(pdf|png|jpe?g|gif|webp)$/.test(name);

  if (gorunur) {
    const w = window.open(res.url, '_blank', 'noopener');
    if (!w) downloadObjectUrl(res.url, res.meta.fileName);
    setTimeout(() => URL.revokeObjectURL(res.url), 120000);
  } else {
    downloadObjectUrl(res.url, res.meta.fileName || (smtKodu + '.docx'));
    toast('Dosya indirildi: ' + (res.meta.fileName || smtKodu));
  }
}

// Tek veya toplu silme. tumu=true ise onay metni farklı olur.
// Tek veya toplu silme. tumu=true ise onay metni farklı olur.
async function sartlariSil(kodlar, tumu) {
  const liste = Array.from(new Set((kodlar || []).filter(Boolean)));
  if (!liste.length) return toast('Silinecek dosya seçilmedi');

  const onay = tumu
    ? `Bu dönemdeki ${liste.length} şartname dosyasının TAMAMI silinecek. Emin misiniz?`
    : `${liste.length} şartname silinecek:` + String.fromCharCode(10) +
      liste.slice(0, 8).join(', ') + (liste.length > 8 ? ` … +${liste.length - 8}` : '');
  if (!confirm(onay)) return;

  let ok = 0;
  const hatalar = [];
  const toplam = liste.length;

  for (let i = 0; i < toplam; i++) {
    sartDurumYaz(`Siliniyor ${i + 1}/${toplam}…`);
    try {
      await api.deleteSartname(liste[i]);
      ok++;
    } catch (e) {
      hatalar.push(`${liste[i]}: ${api.firebaseHata(e)}`);
      if (/yetki|permission-denied|kota/i.test(hatalar[hatalar.length - 1])) break;
    }
  }

  await renderSartList();
  toast(`${ok}/${toplam} şartname silindi`);
  if (hatalar.length) {
    alert(`Silinemeyen (${hatalar.length}):` + String.fromCharCode(10) + hatalar.slice(0, 6).join(String.fromCharCode(10)));
  }
}

async function sartnameSil(smtKodu) {
  if (!confirm(smtKodu + ' şartnamesi silinsin mi?')) return;
  try {
    await api.deleteSartname(smtKodu);
    toast('Şartname silindi');
    await renderSartList();
  } catch (e) {
    alert('Silinemedi: ' + (e.message || e));
  }
}

/* ---------------- Sol menü ---------------- */

const SIDEBAR_KEY = 'dmo.sidebar.collapsed';

function setSidebarCollapsed(v, save) {
  const collapsed = !!v;
  document.body.classList.toggle('sidebar-collapsed', collapsed);
  const btn = $('sidebarToggle');
  if (btn) {
    const ico = btn.querySelector('.st-ico');
    const txt = btn.querySelector('.st-txt');
    if (ico) ico.textContent = collapsed ? '»' : '«';
    if (txt) txt.textContent = collapsed ? 'Menüyü göster' : 'Menüyü gizle';
    btn.title = collapsed ? 'Sol menüyü göster (Ctrl+B)' : 'Sol menüyü gizle (Ctrl+B)';
    btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  }
  if (save) {
    try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (e) { /* yoksay */ }
  }
  // Menü gizliyken "soldaki panel" ifadesi yanıltıcı olur; boş ekranda
  // doğrudan menüyü açan bir düğme gösterilir.
  const bos = $('emptyHint'), bosBtn = $('emptyMenuBtn');
  if (bos) bos.textContent = collapsed
    ? 'Dönem açmak için sol menüyü gösterin.'
    : 'Soldaki panelden bir dönem oluşturun veya açın.';
  if (bosBtn) bosBtn.classList.toggle('hidden', !collapsed);
  if (STATE.donem) {
    // Panel genişliği değişti: sütun genişliklerini yeni alana göre hesapla.
    const hesapla = () => { if (STATE.donem) colWidthsGuncelle(gorunumKolonlari().length); };
    hesapla();
    setTimeout(hesapla, 240);
  }
}

function initSidebar() {
  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_KEY) === '1'; } catch (e) { /* yoksay */ }
  setSidebarCollapsed(collapsed, false);
}

$('sidebarToggle').onclick = () => {
  setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'), true);
};

const bosMenuBtn = $('emptyMenuBtn');
if (bosMenuBtn) bosMenuBtn.onclick = () => setSidebarCollapsed(false, true);

initSidebar();

// Ctrl/Cmd + B ile sol menüyü aç/kapat
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'b') {
    e.preventDefault();
    setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'), true);
  }
});

/* Başlangıç */
if (!configured) {
  showOnly('setupPanel');
}
// Oturum durumu birazdan oturumIzle() ile çözülecek; o zamana kadar giriş
// ekranı bile gösterilmez (gereksiz "giriş ekranı yanıp sönmesi" olmasın).
