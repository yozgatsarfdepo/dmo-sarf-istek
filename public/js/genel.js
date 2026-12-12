// ============================================================
// GENEL KAYIT LİNKİ — kişi girişi
// ============================================================
// Tek bağlantı paylaşılır. Kişi kendini listeden seçer ve kendi
// servis linkine yönlenir; listede yoksa başvuru formunu doldurur.
// Başvurular yönetici onayına düşer.

import api from './veri-kaynagi.js';
import { $, toast, esc, aramaNormal } from './util.js';

const UNVANLAR = {
  dr: ['Prof. Dr.', 'Doç. Dr.', 'Uzm. Dr.', 'Dr. Öğr. Üyesi', 'Dr.', 'Asistan Dr.'],
  diger: ['Hemşire', 'Ebe', 'Sağlık Teknisyeni', 'Anestezi Teknikeri', 'Perfüzyonist',
    'Eczacı', 'Fizyoterapist', 'Diyetisyen', 'Psikolog', 'Odyolog', 'Sekreter', 'Diğer']
};

const TR = new Intl.Collator('tr', { numeric: true, sensitivity: 'base' });

const STATE = {
  kod: '',
  link: null,
  kisiler: []
};

/* ---------------- Yardımcılar ---------------- */

function kodOku() {
  try {
    const q = new URLSearchParams(location.search || '');
    const ham = q.get('kod') || q.get('k') || q.get('genel') || '';
    return String(ham).trim();
  } catch (e) { return ''; }
}

function panelGoster(id) {
  ['loadingPanel', 'errorPanel', 'secPanel', 'formPanel', 'okPanel'].forEach(x => {
    const el = $(x);
    if (el) el.classList.toggle('hidden', x !== id);
  });
}

function hataGoster(mesaj) {
  panelGoster('errorPanel');
  $('errorText').textContent = mesaj || '';
}

function kisiListesi(link) {
  const map = (link && link.kisiler) || {};
  return Object.keys(map)
    .map(id => ({ id, ...(map[id] || {}) }))
    .filter(k => k.aktif !== false)
    .sort((a, b) => TR.compare(String(a.ad || ''), String(b.ad || '')));
}

// Linki okur. İnternet modunda Firestore belgesi herkese açıktır; kurum içi
// modda aynı bilgiyi yerel sunucu kimliksiz olarak verir.
async function linkOku() {
  if (typeof api.genelLinkOku === 'function') return api.genelLinkOku(STATE.kod);
  return api.getGenelLink(STATE.kod);
}

function altSatir(k) {
  // Ad alanı ünvanı zaten içerir ("Uzm. Dr. Mehmet Ekici"); tekrar yazılmaz.
  return [k.brans, k.birim].filter(Boolean).join(' · ');
}

/* ---------------- Kişi listesi ---------------- */

function listeyiCiz() {
  const q = aramaNormal($('kisiAra').value);
  const el = $('kisiList');
  const bos = $('kisiYok');

  const list = q
    ? STATE.kisiler.filter(k => aramaNormal(`${k.ad} ${k.unvan} ${k.brans} ${k.birim}`).includes(q))
    : STATE.kisiler;

  el.innerHTML = list.map(k => `<button type="button" class="kisi" data-kisi="${esc(k.id)}">
      <span>
        <span class="ad">${esc(k.ad || '(adsız)')}</span>
        <span class="alt">${esc(altSatir(k) || '—')}</span>
      </span>
      <span class="go">›</span>
    </button>`).join('');

  bos.classList.toggle('hidden', !!list.length);
  if ([...el.children].length) {
    el.querySelectorAll('[data-kisi]').forEach(b => {
      b.onclick = () => kisiSec(b.dataset.kisi);
    });
  }
}

function sonChipCiz() {
  const chip = $('sonChip');
  let son = '';
  try { son = localStorage.getItem('dmo.genel.son.' + STATE.kod) || ''; } catch (e) { son = ''; }
  const kisi = son ? STATE.kisiler.find(k => k.id === son) : null;
  if (!kisi) { chip.classList.add('hidden'); chip.innerHTML = ''; return; }
  chip.classList.remove('hidden');
  chip.innerHTML = `<span>Bu cihazda son kullanılan: <b>${esc(kisi.ad || '')}</b></span>
    <button type="button" id="sonDevam">Devam et</button>`;
  $('sonDevam').onclick = () => kisiSec(kisi.id);
}

function kisiSec(id) {
  const kisi = STATE.kisiler.find(k => k.id === id);
  if (!kisi) return;
  if (!kisi.token) {
    toast('Bu kişinin bağlantısı tanımsız — yöneticiye bildirin');
    return;
  }

  const pinGerekli = !!(STATE.link && STATE.link.pin);
  const root = $('modalRoot');
  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal">
      <h3>Bu siz misiniz?</h3>
      <div class="kisi-ozet">
        <div style="font-weight:700;">${esc(kisi.ad || '')}</div>
        <div class="hint" style="margin:4px 0 0;">${esc(altSatir(kisi) || '—')}</div>
      </div>
      ${pinGerekli
        ? `<label for="pinGiris" style="margin-top:12px;">PIN</label>
           <input type="text" id="pinGiris" inputmode="numeric" maxlength="6" placeholder="4-6 haneli PIN">
           <p class="hint" id="pinHata" style="color:#b91c1c;"></p>`
        : ''}
      <p class="hint" style="margin-top:10px;">İstekler bu isim adına kaydedilir. Ortak bilgisayarda giriş yaptıysanız işiniz bitince sekmeyi kapatın.</p>
      <div class="actions">
        <button class="btn btn-gray" id="vazgec">Vazgeç</button>
        <button class="btn" id="devam">Devam et</button>
      </div>
    </div>
  </div>`;

  const devamEt = () => {
    if (pinGerekli) {
      const girilen = String($('pinGiris').value || '').trim();
      if (girilen !== String(STATE.link.pin)) {
        $('pinHata').textContent = 'PIN hatalı.';
        $('pinGiris').value = '';
        $('pinGiris').focus();
        return;
      }
    }
    try { localStorage.setItem('dmo.genel.son.' + STATE.kod, kisi.id); } catch (e) { /* yoksay */ }
    location.href = 'service?token=' + encodeURIComponent(kisi.token);
  };

  $('vazgec').onclick = () => { root.innerHTML = ''; };
  $('devam').onclick = devamEt;
  if (pinGerekli) {
    $('pinGiris').addEventListener('keydown', e => { if (e.key === 'Enter') devamEt(); });
    setTimeout(() => $('pinGiris').focus(), 60);
  }
}

/* ---------------- Kayıt formu ---------------- */

function unvanDoldur(tip) {
  const list = UNVANLAR[tip] || UNVANLAR.diger;
  $('unvan').innerHTML = list.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('');
}

function bransDoldur() {
  const list = (STATE.link && Array.isArray(STATE.link.branslar)) ? STATE.link.branslar : [];
  $('brans').innerHTML = '<option value="">— Seçin —</option>' +
    list.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('') +
    '<option value="__diger__">Diğer (yazacağım)</option>';
  $('bransDiger').classList.add('hidden');
  $('bransDiger').value = '';
}

function formuAc() {
  panelGoster('formPanel');
  const birim = (STATE.link && STATE.link.birim) || '';
  $('birim').value = birim;
  $('ad').value = '';
  $('formMsg').textContent = '';
  $('formMeta').textContent = (STATE.link && STATE.link.ad) ? STATE.link.ad : '';
  unvanDoldur('dr');
  bransDoldur();
  document.querySelector('input[name="tip"][value="dr"]').checked = true;
  setTimeout(() => $('ad').focus(), 60);
}

function seciliTip() {
  const el = document.querySelector('input[name="tip"]:checked');
  return el ? el.value : 'diger';
}

function seciliBrans() {
  const v = $('brans').value;
  if (v === '__diger__') return String($('bransDiger').value || '').trim();
  return String(v || '').trim();
}

async function formuGonder() {
  const ad = String($('ad').value || '').trim();
  const unvan = String($('unvan').value || '').trim();
  const brans = seciliBrans();
  const birim = String($('birim').value || '').trim();
  const tip = seciliTip();
  const msg = $('formMsg');

  if (ad.length < 3) { msg.textContent = 'Ad soyad en az 3 karakter olmalı.'; $('ad').focus(); return; }
  if (!brans) { msg.textContent = 'Branş seçin (veya "Diğer" yazın).'; return; }
  if (!unvan) { msg.textContent = 'Ünvan seçin.'; return; }

  // Aynı ad + branş varsa listeden seçmesini öner.
  const tamAd = unvan ? `${unvan} ${ad}` : ad;
  const mukerrer = STATE.kisiler.find(k =>
    aramaNormal(k.ad || '') === aramaNormal(tamAd) &&
    aramaNormal(k.brans || '') === aramaNormal(brans));
  if (mukerrer) {
    msg.innerHTML = `Bu ad ve branşta kayıt var: <b>${esc(mukerrer.ad || '')}</b>. ` +
      `Sizseniz listeden seçin. <button type="button" class="btn btn-gray" style="padding:4px 8px;font-size:11.5px;margin-left:6px;" id="mukerrerSec">Listeden seç</button>`;
    const b = $('mukerrerSec');
    if (b) b.onclick = () => { panelGoster('secPanel'); $('kisiAra').value = mukerrer.ad || ''; listeyiCiz(); };
    return;
  }

  const btn = $('formGonder');
  btn.disabled = true;
  msg.textContent = 'Gönderiliyor…';

  try {
    await api.submitKayitTalebi({ kod: STATE.kod, ad, unvan, tip, brans, birim });
    $('okText').innerHTML = `<b>${esc(unvan + ' ' + ad)}</b> adına başvurunuz alındı.` +
      `<br>Yönetici onayladıktan sonra bu bağlantıdan adınızı seçerek giriş yapabilirsiniz.`;
    panelGoster('okPanel');
  } catch (e) {
    msg.textContent = 'Gönderilemedi: ' + (e && e.message ? e.message : e);
  } finally {
    btn.disabled = false;
  }
}

function metaYaz() {
  const link = STATE.link || {};
  const parcalar = [];
  if (link.birim) parcalar.push(link.birim);
  parcalar.push(`${STATE.kisiler.length} kayıtlı kişi`);
  parcalar.push(`${(link.donemler || []).length} liste`);

  const s = String(link.bitis || '');
  const ms = s ? new Date(s).getTime() : NaN;
  const basS = String(link.baslangic || '');
  const basMs = basS ? new Date(basS).getTime() : NaN;
  const fmt = v => new Date(v).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  if (!isNaN(basMs) && Date.now() < basMs) {
    parcalar.push(`${fmt(basMs)} tarihinde açılacak`);
  } else if (!s || isNaN(ms)) {
    parcalar.push('süresiz');
  } else {
    const kalan = ms - Date.now();
    if (kalan <= 0) parcalar.push('süre doldu — yalnızca görüntüleme');
    else {
      const gun = Math.floor(kalan / 86400000);
      const saat = Math.floor((kalan % 86400000) / 3600000);
      parcalar.push(gun > 0 ? `${gun} gün kaldı` : `${Math.max(1, saat)} saat kaldı`);
    }
  }
  $('linkMeta').textContent = parcalar.join(' · ');
}

/* ---------------- Başlat ---------------- */

async function boot() {
  STATE.kod = kodOku();
  if (!STATE.kod) {
    hataGoster('Bağlantı kodu bulunamadı. Adresin sonunda "?kod=..." bölümü olmalı.');
    return;
  }

  try {
    STATE.link = await linkOku();
    const link = STATE.link;
    if (!link) { hataGoster('Bu bağlantı silinmiş veya hiç var olmamış.'); return; }
    if (link.aktif === false) { hataGoster('Bu bağlantı yönetici tarafından kapatılmış.'); return; }

    STATE.kisiler = kisiListesi(link);

    $('linkAd').textContent = link.ad || 'Personel Girişi';
    metaYaz();

    panelGoster('secPanel');
    listeyiCiz();
    sonChipCiz();

    $('kisiAra').addEventListener('input', listeyiCiz);
    $('kayitBtn').onclick = formuAc;

    document.querySelectorAll('input[name="tip"]').forEach(r => {
      r.onchange = () => unvanDoldur(seciliTip());
    });
    $('brans').onchange = () => {
      const diger = $('brans').value === '__diger__';
      $('bransDiger').classList.toggle('hidden', !diger);
      if (diger) $('bransDiger').focus();
    };
    $('formIptal').onclick = () => { panelGoster('secPanel'); listeyiCiz(); };
    $('formGonder').onclick = formuGonder;
    $('ad').addEventListener('keydown', e => { if (e.key === 'Enter') formuGonder(); });
    $('okKapat').onclick = () => {
      panelGoster('secPanel');
      $('kisiAra').value = '';
      linkOku().then(l => {
        if (!l) return;
        STATE.link = l;
        STATE.kisiler = kisiListesi(l);
        metaYaz();
        listeyiCiz();
        sonChipCiz();
      }).catch(() => {});    };
  } catch (e) {
    const detay = api.firebaseHata ? api.firebaseHata(e) : (e && e.message ? e.message : e);
    hataGoster('Bağlantı okunamadı: ' + detay);
  }
}

boot();
