// ============================================================
// SERVİS PORTALI
// ============================================================
import { configured, modEtiketi } from './oturum.js';
import api from './veri-kaynagi.js';
import {
  $, toast, esc, fmt, fmtTs, extractToken, cleanToken, tokenFromLocation, downloadObjectUrl,
  kodHucre, kodTitle, aramaNormal
} from './util.js';
import { sayfaliYazdir } from './print.js';

const STATE = {
  token: '',
  pub: null,
  service: { id: '', name: '' },
  uyeler: [],           // linkin bağlı olduğu listeler (dönemler)
  donem: null,          // seçili liste
  materialsCache: {},   // donemId -> malzeme listesi
  materialsSurum: {},   // donemId -> malzeme listesi sürümü
  materials: [],
  listPage: 1,
  listPageSize: 200,
  listSignature: '',
  branslar: [],
  requests: {},
  requestInfo: {},
  sureBaslamadi: false,
  sureBitti: false,
  sureKilitli: false,
  selectedServiceId: null
};

let unsubscribe = null;

/* ---------------- Ekranlar ---------------- */

function hideAll() {
  ['setupPanel', 'tokenPanel', 'errorPanel', 'loginPanel', 'app'].forEach(id => {
    $(id).classList.add('hidden');
  });
}

function showSetup() {
  hideAll();
  $('setupPanel').classList.remove('hidden');
}

function showTokenPanel() {
  hideAll();
  $('tokenPanel').classList.remove('hidden');
}

function showError(msg) {
  hideAll();
  $('errorPanel').classList.remove('hidden');
  $('errorText').textContent = 'Hata: ' + msg;
  $('errorToken').textContent = STATE.token ? 'Kullanılan link kodu: ' + STATE.token : '';
}

/* ---------------- Sekmeler ---------------- */

function activateTab(name) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tabpane').forEach(p => p.classList.add('hidden'));
  const pane = $('pane-' + name);
  if (pane) pane.classList.remove('hidden');
  if (name === 'my') renderMy();
}

document.querySelectorAll('.tab').forEach(btn => {
  btn.onclick = () => activateTab(btn.dataset.tab);
});

/* ---------------- Veri ---------------- */

function applyPublicData(pub, donemId) {
  const istekler = api.hubIstekler(pub, donemId);
  const requests = {}, requestInfo = {};
  const sid = STATE.selectedServiceId;

  Object.keys(istekler).forEach(key => {
    const rec = istekler[key] || {};
    const miktar = Number(rec.miktar) || 0;
    if (!miktar) return;
    if (!requests[key]) requests[key] = {};
    requests[key][sid] = miktar;
    if (!requestInfo[key]) requestInfo[key] = {};
    requestInfo[key][sid] = {
      miktar,
      tarih: rec.tarih || '',
      y: rec.y === true,
      e: rec.e === undefined || rec.e === null ? null : Number(rec.e)
    };
  });

  STATE.requests = requests;
  STATE.requestInfo = requestInfo;
}

/* ---------------- Süre (başlangıç / bitiş) durumu ---------------- */
// Tarih aralığı dışında portal salt-okunur olur: yeni istek eklenemez,
// mevcut istekler görüntülenip yazdırılabilir. Aynı kural sunucuda da geçerlidir.
// Banner'ı yalnızca metin gerçekten değiştiğinde yeniden yaz (her 30 sn'de
// gereksiz yeniden boyama olmasın).
let _bannerImza = '';

function sureDurumGuncelle() {
  const basMs = api.bitisMs(STATE.pub ? STATE.pub.istekBaslangic : null);
  const bitMs = api.bitisMs(STATE.pub ? STATE.pub.istekBitis : null);
  const simdi = Date.now();

  const baslamadi = basMs !== null && simdi < basMs;
  const doldu = bitMs !== null && simdi > bitMs;
  STATE.sureBaslamadi = baslamadi;
  STATE.sureBitti = doldu;
  STATE.sureKilitli = baslamadi || doldu;

  const el = $('sureBanner');
  if (!el) return;

  const imza = [baslamadi ? 1 : 0, doldu ? 1 : 0, basMs || 0, bitMs || 0].join('|');
  if (imza === _bannerImza) return;
  _bannerImza = imza;

  if (basMs === null && bitMs === null) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }

  const yaz = ms => new Date(ms).toLocaleString('tr-TR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  const bitisMetin = bitMs === null ? '' : yaz(bitMs);
  const basMetin = basMs === null ? '' : yaz(basMs);

  el.classList.remove('hidden');
  if (baslamadi) {
    el.className = 'sure-banner bilgi no-print';
    el.innerHTML = `🕒 <b>Talep dönemi henüz başlamadı</b> (${esc(basMetin)}). ` +
      `O tarihten itibaren istek ekleyebilirsiniz; şimdilik listeyi inceleyebilirsiniz.`;
  } else if (doldu) {
    el.className = 'sure-banner no-print';
    el.innerHTML = `⏰ <b>Talep süresi doldu</b> (${esc(bitisMetin)}). Yeni istek eklenemez veya değiştirilemez; ` +
      `mevcut isteklerinizi görüntüleyip yazdırabilirsiniz.`;
  } else {
    el.className = 'sure-banner bilgi no-print';
    const basNot = (basMs !== null && basMetin) ? `${esc(basMetin)} – ` : '';
    el.innerHTML = `⏳ Talep dönemi: <b>${basNot}${esc(bitisMetin)}</b>. Sonrasında yeni istek eklenemez.`;
  }
}

// Kilitliyken gösterilecek kısa uyarı metni.
function kilitMesaji() {
  return STATE.sureBaslamadi
    ? 'Talep dönemi henüz başlamadı — istek eklenemez'
    : 'Talep süresi doldu — yeni istek eklenemez';
}

/* ---------------- Listeler (dönemler) ---------------- */

function donemEtiket(u) {
  const ad = String((u && u.ad) || '').trim() || 'Liste';
  return (u && u.aySure) ? `${ad} · ${u.aySure} aylık` : ad;
}

function uyeBul(donemId) {
  return STATE.uyeler.find(u => u.donemId === donemId) || null;
}

// Başlıktaki liste seçimi: link birden fazla listeye bağlıysa geçiş yapılabilir.
function listeSecenekleri() {
  const sel = $('listSelect');
  if (!sel) return;
  sel.innerHTML = STATE.uyeler.map(u =>
    `<option value="${esc(u.donemId)}"${STATE.donem && STATE.donem.id === u.donemId ? ' selected' : ''}>` +
    `${esc(donemEtiket(u))}</option>`).join('');
  sel.disabled = STATE.uyeler.length < 2;
  sel.title = STATE.uyeler.length < 2 ? 'Bu link tek listeye bağlı' : 'İhale listesi (dönem)';
}

// Seçilen listeyi açar: malzemeler (önbelleğe alınır), branşlar ve talepler.
async function listeAc(donemId) {
  const u = uyeBul(donemId) || STATE.uyeler[0];
  if (!u) { showError('Bu link hiçbir listeye bağlı değil.'); return; }

  const surum = String(u.malzemeUpdatedAt || '');
  // listMaterials sürüm/önbellek kontrolünü kendisi yapar; eski veride 10 dk TTL uygular.
  STATE.materialsCache[u.donemId] = await api.listMaterials(u.donemId, { updatedAt: surum });
  STATE.materialsSurum[u.donemId] = surum;

  STATE.donem = { id: u.donemId, ad: u.ad, aySure: u.aySure, malzemeUpdatedAt: surum };
  STATE.selectedServiceId = u.serviceId || '';
  STATE.materials = STATE.materialsCache[u.donemId];
  STATE.branslar = Array.isArray(u.branslar) ? u.branslar : [];
  applyPublicData(STATE.pub, u.donemId);

  $('svcName').textContent = STATE.service.name || 'Servis';
  const kisi = (STATE.pub && STATE.pub.kisi) || null;
  $('donemAd').textContent = '📅 ' + (u.ad || '-') + (u.aySure ? ` · ${u.aySure} aylık ihale` : '') +
    (kisi && (kisi.brans || kisi.birim)
      ? ` · ${[kisi.brans, kisi.birim].filter(Boolean).map(String).join(' / ')}`
      : '');

  $('bransSelect').innerHTML = '<option value="">Tümü</option>' +
    STATE.branslar.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('');

  sureDurumGuncelle();
  listeSecenekleri();
  renderList();
  renderMy();
}

function subscribe(token) {
  if (unsubscribe) unsubscribe();
  unsubscribe = api.watchPublicData(token, (pub, err) => {
    if (err) return;
    if (!pub) { showError('Bu link kaldırılmış veya geçersiz.'); return; }

    STATE.pub = pub;
    STATE.service = { id: STATE.service.id, name: String(pub.name || '').trim() };
    STATE.uyeler = api.hubUyeler(pub);
    sureDurumGuncelle();

    if ($('loginPanel').classList.contains('hidden') && STATE.donem) {
      const secili = uyeBul(STATE.donem.id);
      if (!secili) {
        // Liste linkten çıkarıldı: ilk geçerli listeye geç.
        if (STATE.uyeler.length) listeAc(STATE.uyeler[0].donemId).catch(() => {});
        else showError('Bu link hiçbir listeye bağlı değil.');
        return;
      }

      // Malzeme listesi değiştiyse (yönetici yeni Excel yükledi) tazele.
      const yeniSurum = String(secili.malzemeUpdatedAt || '');
      if (yeniSurum && yeniSurum !== String(STATE.donem.malzemeUpdatedAt || '')) {
        api.listMaterials(secili.donemId, { updatedAt: yeniSurum }).then(materials => {
          STATE.materialsCache[secili.donemId] = materials;
          STATE.materialsSurum[secili.donemId] = yeniSurum;
          STATE.materials = materials;
          STATE.donem.malzemeUpdatedAt = yeniSurum;
          STATE.donem.ad = secili.ad || STATE.donem.ad;
          STATE.donem.aySure = Number(secili.aySure) || 0;
          STATE.branslar = Array.isArray(secili.branslar) ? secili.branslar : STATE.branslar;
          $('bransSelect').innerHTML = '<option value="">Tümü</option>' +
            STATE.branslar.map(b => `<option value="${esc(b)}">${esc(b)}</option>`).join('');
          $('donemAd').textContent = '📅 ' + (STATE.donem.ad || '-') +
            (STATE.donem.aySure ? ` · ${STATE.donem.aySure} aylık ihale` : '');
          applyPublicData(pub, secili.donemId);
          listeSecenekleri();
          renderList();
          renderMy();
        }).catch(() => { /* bir sonraki açılışta tekrar denenir */ });
        return;
      }

      STATE.branslar = Array.isArray(secili.branslar) ? secili.branslar : STATE.branslar;
      applyPublicData(pub, STATE.donem.id);
      listeSecenekleri();
      renderList();
      renderMy();
      return;
    }

    // Giriş ekranı açıkken liste seçenekleri tazelenir.
    const sel = $('loginDonem');
    if (sel && STATE.uyeler.length && !$('loginPanel').classList.contains('hidden')) {
      const eski = sel.value;
      sel.innerHTML = STATE.uyeler.map(u =>
        `<option value="${esc(u.donemId)}">${esc(donemEtiket(u))}</option>`).join('');
      if (eski && uyeBul(eski)) sel.value = eski;
      const badge = $('loginSvcName');
      if (badge) badge.textContent = '👤 ' + (STATE.service.name || 'Servis (ad tanımsız)');
    }
  });
}

async function loadService() {
  hideAll();
  $('loginPanel').classList.remove('hidden');
  $('loginBtn').disabled = true;
  $('loginDonem').innerHTML = '<option value="">— Yükleniyor... —</option>';

  try {
    const pub = await api.getPublicData(STATE.token);
    if (!pub) {
      showError('Bu link geçersiz veya kaldırılmış.');
      return;
    }

    STATE.pub = pub;
    STATE.service = { id: String(pub.serviceId || ''), name: String(pub.name || '').trim() };
    STATE.uyeler = api.hubUyeler(pub);

    if (!STATE.uyeler.length) {
      showError('Bu link hiçbir listeye bağlı değil. Yöneticiden bu servisin listelerini tanımlamasını isteyin.');
      return;
    }

    const svcLabel = STATE.service.name || 'Servis (ad tanımsız)';
    const badge = $('loginSvcName');
    badge.textContent = '👤 ' + svcLabel;
    badge.classList.remove('hidden');

    $('loginHint').textContent = STATE.uyeler.length > 1
      ? 'Bu link birden fazla listeye bağlı. Hangi listede işlem yapacağınızı seçin.'
      : 'Devam etmek için listeyi kontrol edip giriş yapın.';

    $('loginDonem').innerHTML = STATE.uyeler.map(u =>
      `<option value="${esc(u.donemId)}">${esc(donemEtiket(u))}</option>`).join('');

    $('loginMsg').textContent = STATE.service.name
      ? ''
      : '⚠️ Bu servisin adı tanımsız. Admin panelinden "✏️" ile ad verebilirsiniz.';

    $('loginBtn').disabled = false;
    $('loginBtn').onclick = async () => {
      const btn = $('loginBtn');
      btn.disabled = true;
      try {
        hideAll();
        $('app').classList.remove('hidden');
        activateTab('list');
        await listeAc($('loginDonem').value);
        guideGoster();
      } catch (e) {
        showError('Liste açılamadı: ' + (e && e.message ? e.message : e));
      } finally {
        btn.disabled = false;
      }
    };

    subscribe(STATE.token);
  } catch (e) {
    showError('Bağlantı hatası: ' + (e && e.message ? e.message : e));
  }
}

/* ---------------- Listeler ---------------- */

/* Sayfalama: binlerce satırlık listelerde tarayıcı kilitlenmesin. */
const LIST_PAGE_SIZES = [100, 200, 500, 1000, 0];

function renderListPager(toplam, sayfa, sayfaSayisi) {
  const el = $('listPager');
  if (!el) return;
  if (!toplam) { el.innerHTML = ''; return; }

  const secenek = LIST_PAGE_SIZES
    .map(n => `<option value="${n}"${n === STATE.listPageSize ? ' selected' : ''}>${n ? n + ' / sayfa' : 'Tümü'}</option>`)
    .join('');

  el.innerHTML = `
    <button class="btn btn-sm btn-gray" data-lpage="1" ${sayfa <= 1 ? 'disabled' : ''}>«</button>
    <button class="btn btn-sm btn-gray" data-lpage="${sayfa - 1}" ${sayfa <= 1 ? 'disabled' : ''}>‹</button>
    <span class="pager-info">${toplam} satır · Sayfa ${sayfa} / ${sayfaSayisi}</span>
    <button class="btn btn-sm btn-gray" data-lpage="${sayfa + 1}" ${sayfa >= sayfaSayisi ? 'disabled' : ''}>›</button>
    <button class="btn btn-sm btn-gray" data-lpage="${sayfaSayisi}" ${sayfa >= sayfaSayisi ? 'disabled' : ''}>»</button>
    <select id="listPageSize" title="Sayfa başına satır">${secenek}</select>`;

  el.querySelectorAll('[data-lpage]').forEach(b => {
    b.onclick = () => {
      const p = Number(b.dataset.lpage) || 1;
      if (p === STATE.listPage) return;
      STATE.listPage = p;
      renderList();
      const wrap = $('listBody').closest('.table-wrap');
      if (wrap) wrap.scrollTop = 0;
    };
  });

  const sel = $('listPageSize');
  if (sel) {
    sel.onchange = () => {
      STATE.listPageSize = Number(sel.value) || 0;
      STATE.listPage = 1;
      renderList();
    };
  }
}

function renderList() {
  const brans = $('bransSelect').value;
  const filter = $('matFilter').value;
  const body = $('listBody');
  const q = aramaNormal(filter);   // sorgu bir kez sadeleştirilir

  const eslesen = [];
  for (const m of STATE.materials) {
    if (brans && !(m.branslar || []).includes(brans)) continue;
    const searchStr = m.arama !== undefined
      ? m.arama
      : aramaNormal(`${m.tanim || ''} ${m.sutKodu || ''} ${m.tasinirKodu || ''} ${m.smtKodu || ''}`);
    if (q && !searchStr.includes(q)) continue;
    eslesen.push(m);
  }

  const imza = `${brans}|${filter}|${STATE.listPageSize}`;
  if (STATE.listSignature !== imza) { STATE.listSignature = imza; STATE.listPage = 1; }

  const boyut = STATE.listPageSize > 0 ? STATE.listPageSize : Math.max(1, eslesen.length);
  const sayfaSayisi = Math.max(1, Math.ceil(eslesen.length / boyut));
  const sayfa = Math.min(Math.max(1, STATE.listPage || 1), sayfaSayisi);
  STATE.listPage = sayfa;
  const bas = (sayfa - 1) * boyut;
  const dilim = eslesen.slice(bas, bas + boyut);

  let html = '';
  dilim.forEach((m, idx) => {
    const mevcut = STATE.requests[m.key] ? STATE.requests[m.key][STATE.selectedServiceId] : undefined;
    const sartBtn = m.smtKodu
      ? `<button class="btn btn-sm btn-orange" data-sart="${esc(m.smtKodu)}" title="Şartnameyi aç">📄</button>`
      : '<span class="hint">—</span>';
    const islem = STATE.sureKilitli
      ? (mevcut
          ? `<span class="badge" title="${esc(kilitMesaji())}">${fmt(mevcut)}</span>`
          : `<span class="hint" title="${esc(kilitMesaji())}">—</span>`)
      : `<button class="btn btn-sm ${mevcut ? 'btn-gray' : 'btn-green'}" data-add="${esc(m.key)}">
          ${mevcut ? '✏️ Güncelle' : '➕ Ekle'}
        </button>`;

    html += `<tr>
      <td>${bas + idx + 1}</td>
      <td class="kod-cell" title="${kodTitle(m.sutKodu)}">${kodHucre(m.sutKodu)}</td>
      <td class="kod-cell" title="${kodTitle(m.tasinirKodu)}">${kodHucre(m.tasinirKodu)}</td>
      <td title="${esc(m.tanim)}">${esc(m.tanim)}</td>
      <td>${esc(m.smtKodu)}</td>
      <td title="${esc((m.branslar || []).join(', '))}">${esc((m.branslar || []).join(', '))}</td>
      <td style="text-align:center;">${sartBtn}</td>
      <td style="text-align:center;">${islem}</td>
    </tr>`;
  });

  body.innerHTML = html || '<tr><td colspan="8" style="text-align:center;">Kayıt yok</td></tr>';
  $('countBadge').textContent = eslesen.length + ' malzeme';
  if (eslesen.length > 0) $('countBadge').textContent += ' · ' + Object.keys(STATE.requests).length + ' istek';
  renderListPager(eslesen.length, sayfa, sayfaSayisi);

  body.querySelectorAll('[data-sart]').forEach(b => {
    b.onclick = () => sartnameIndir(b.dataset.sart);
  });
  body.querySelectorAll('[data-add]').forEach(b => {
    b.onclick = () => openAmountModal(b.dataset.add);
  });
}

function renderMy() {
  const body = $('myBody');
  let html = '', i = 0;
  const rows = [];

  for (const m of STATE.materials) {
    const v = STATE.requests[m.key] ? STATE.requests[m.key][STATE.selectedServiceId] : undefined;
    if (!v) continue;
    const rec = STATE.requestInfo[m.key] ? STATE.requestInfo[m.key][STATE.selectedServiceId] : null;
    rows.push({ ...m, miktar: Number(v), tarih: rec ? rec.tarih : '', y: !!(rec && rec.y), e: rec ? rec.e : null });
  }

  rows.forEach(r => {
    i++;
    const islemHucre = STATE.sureKilitli
      ? `<span class="hint" title="${esc(kilitMesaji())}">kilitli</span>`
      : `<button class="btn btn-sm btn-gray" data-edit="${esc(r.key)}" title="Miktarı güncelle">✏️</button>
         <button class="btn btn-sm btn-red" data-del="${esc(r.key)}" title="Sil">🗑</button>`;

    html += `<tr>
      <td>${i}</td>
      <td class="kod-cell" title="${kodTitle(r.sutKodu)}">${kodHucre(r.sutKodu)}</td>
      <td class="kod-cell" title="${kodTitle(r.tasinirKodu)}">${kodHucre(r.tasinirKodu)}</td>
      <td title="${esc(r.tanim)}">${esc(r.tanim)}${r.y ? `<div class="kisi-not" title="Yönetici bu miktarı ${r.e === null || r.e === undefined ? 'belirledi' : fmt(r.e) + ' → ' + fmt(r.miktar) + ' olarak değiştirdi'}">👤 yönetici belirledi${r.e === null || r.e === undefined ? '' : ` · önce ${fmt(r.e)}`}</div>` : ''}</td>      <td style="text-align:right; font-variant-numeric:tabular-nums; font-weight:600;">${fmt(r.miktar)}</td>
      <td style="font-size:11px; white-space:nowrap;">${esc(fmtTs(r.tarih))}</td>
      <td class="no-print" style="text-align:center; white-space:nowrap;">${islemHucre}</td>
    </tr>`;
  });

  body.innerHTML = html || '<tr><td colspan="7" style="text-align:center; padding:24px;">Henüz istek yok</td></tr>';

  const pill = $('myCount');
  if (pill) pill.textContent = rows.length;

  body.querySelectorAll('[data-edit]').forEach(b => {
    b.onclick = () => openAmountModal(b.dataset.edit);
  });
  body.querySelectorAll('[data-del]').forEach(b => {
    b.onclick = () => istekSil(b.dataset.del);
  });
}

/* ---------------- Taahhüt metni ---------------- */

// Taahhüt yalnızca yazdırma çıktısında yer alır (İsteklerim tablosunun altında gösterilmez),
// böylece tablo alanı daralmaz.
function taahhutBilgi(kalem) {
  const d = STATE.donem || {};
  const ay = Number(d.aySure) || 0;
  const svc = String((STATE.service && STATE.service.name) || '').trim() || 'Servisimiz';
  const sure = ay ? `${ay} aylık` : 'ihale süresi boyunca';
  const ayTxt = ay ? `${ay} ay` : 'ihale süresi';
  const kisiMi = !!(STATE.pub && STATE.pub.tip === 'kisi');

  // Kişi girişinde metin tekildir ve kişinin ünvanı/branşı kullanılır.
  if (kisiMi) {
    const k = (STATE.pub && STATE.pub.kisi) || {};
    const kim = [svc, k.brans].filter(Boolean).join(' — ');
    return {
      ay, svc, kalem,
      metin: `Yukarıda listelenen ${kalem} kalem malzeme, ${kim} olarak ${sure} ihtiyacım için tarafımdan ` +
        `talep edilmiştir. Söz konusu malzemeleri ${ayTxt} boyunca kullanacağımı ve miktarların ` +
        `gerçek ihtiyaca uygun olduğunu beyan ve taahhüt ederim.`
    };
  }

  return {
    ay, svc, kalem,
    metin: `Yukarıda listelenen ${kalem} kalem malzeme, ${svc} servisinin ${sure} ihtiyacı için tarafımızdan ` +
      `talep edilmiştir. Söz konusu malzemeleri ${ayTxt} boyunca kullanacağımızı ve miktarların servisimizin ` +
      `gerçek ihtiyacına uygun olduğunu beyan ve taahhüt ederiz.`
  };
}

/* ---------------- Miktar girişi ---------------- */

function openAmountModal(key) {
  if (STATE.sureKilitli) return toast(kilitMesaji());
  const m = STATE.materials.find(x => x.key === key);
  if (!m) return;
  const mevcut = (STATE.requests[m.key] && STATE.requests[m.key][STATE.selectedServiceId]) || '';
  const root = $('modalRoot');
  const liste = (STATE.donem && STATE.donem.ad) ? STATE.donem.ad : '';

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal">
      <h3>${mevcut ? '✏️ Miktarı Güncelle' : 'Miktar Gir'}</h3>
      <div class="mat-info">
        <div>${esc(m.tanim)}</div>
        ${liste ? `<div class="hint" style="margin-top:4px;">📅 ${esc(liste)}</div>` : ''}
      </div>
      <label>İstenen Miktar (ADET):</label>
      <input type="number" id="modalAmt" min="1" step="1" value="${mevcut || ''}">
      <div class="actions">
        <button class="btn btn-gray" id="modalCancel">İptal</button>
        <button class="btn btn-green" id="modalSave">✅ ${mevcut ? 'Güncelle' : 'Onayla'}</button>
      </div>
    </div>
  </div>`;

  $('modalCancel').onclick = () => { root.innerHTML = ''; };
  $('modalSave').onclick = () => kaydetModal(key);
  $('modalAmt').addEventListener('keydown', e => {
    if (e.key === 'Enter') kaydetModal(key);
  });
  setTimeout(() => { const el = $('modalAmt'); if (el) el.focus(); }, 50);
}

async function kaydetModal(key) {
  if (STATE.sureKilitli) return toast(kilitMesaji());
  const v = Number($('modalAmt').value);
  if (!v || v <= 0) { toast('Geçerli bir miktar girin'); return; }
  if (!STATE.donem) { toast('Önce bir liste açın'); return; }

  const btn = $('modalSave');
  if (btn) btn.disabled = true;

  try {
    const res = await api.saveRequestByToken(STATE.token, STATE.donem.id, key, v);
    STATE.requests[key] = STATE.requests[key] || {};
    STATE.requests[key][STATE.selectedServiceId] = v;
    STATE.requestInfo[key] = STATE.requestInfo[key] || {};
    // Servis kendi miktarını yazdı: yönetici işareti ve eski değer kalkar.
    STATE.requestInfo[key][STATE.selectedServiceId] = {
      miktar: v, tarih: (res && res.tarih) || new Date().toISOString(), y: false, e: null
    };
    $('modalRoot').innerHTML = '';
    toast('İstek kaydedildi');
    renderList();
    renderMy();
  } catch (e) {
    if (btn) btn.disabled = false;
    toast('Kaydedilemedi: ' + (e && e.message ? e.message : e));
  }
}

async function istekSil(key) {
  if (!STATE.donem) return;
  if (STATE.sureKilitli) return toast(kilitMesaji());
  if (!confirm('Bu istek silinsin mi?')) return;
  try {
    await api.deleteRequestByToken(STATE.token, STATE.donem.id, key);
    if (STATE.requests[key]) delete STATE.requests[key][STATE.selectedServiceId];
    if (STATE.requestInfo[key]) delete STATE.requestInfo[key][STATE.selectedServiceId];
    toast('Silindi');
    renderList();
    renderMy();
  } catch (e) {
    toast('Silinemedi: ' + (e && e.message ? e.message : e));
  }
}

/* ---------------- Şartname ---------------- */

// Word önizleyici (mammoth.js) yalnızca ilk kullanımda CDN'den yüklenir
let mammothPromise = null;

function loadMammoth() {
  if (window.mammoth) return Promise.resolve(window.mammoth);
  if (!mammothPromise) {
    mammothPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';
      s.onload = () => (window.mammoth ? resolve(window.mammoth) : reject(new Error('kütüphane yüklenemedi')));
      s.onerror = () => reject(new Error('Önizleme kütüphanesi yüklenemedi'));
      document.head.appendChild(s);
    });
  }
  return mammothPromise;
}

function sartTuru(meta) {
  const name = String((meta && meta.fileName) || '').toLowerCase();
  const type = String((meta && meta.contentType) || '').toLowerCase();
  if (type === 'application/pdf' || /\.pdf$/.test(name)) return 'pdf';
  if (type.indexOf('wordprocessingml') !== -1 || /\.docx$/.test(name)) return 'docx';
  if (type === 'application/msword' || /\.doc$/.test(name)) return 'doc';
  if (type.indexOf('image/') === 0 || /\.(png|jpe?g|gif|webp)$/.test(name)) return 'resim';
  return 'diger';
}

async function sartnameIndir(smtKodu) {
  if (!smtKodu) return;

  let res = null;
  try { res = await api.readSartname(smtKodu); } catch (e) { res = null; }
  if (!res) { alert('Şartname bulunamadı: ' + smtKodu); return; }

  const tur = sartTuru(res.meta);

  if (tur === 'pdf' || tur === 'resim') {
    window.open(res.url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(res.url), 120000);
    return;
  }

  if (tur === 'docx') { docxOnizle(smtKodu, res); return; }

  downloadObjectUrl(res.url, res.meta.fileName || (smtKodu + '.doc'));
  toast('Dosya indirildi');
}

function docxOnizle(smtKodu, res) {
  const root = $('modalRoot');
  const dosyaAdi = res.meta.fileName || (smtKodu + '.docx');

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-doc">
      <div class="doc-head">
        <div class="doc-title"><b>${esc(smtKodu)}</b><span class="hint"> · ${esc(dosyaAdi)}</span></div>
        <div class="doc-acts">
          <button class="btn btn-sm btn-gray" id="docDownload">⬇ İndir</button>
          <button class="btn btn-sm" id="docClose">Kapat</button>
        </div>
      </div>
      <div class="doc-body" id="docBody"><div class="hint">Word belgesi hazırlanıyor…</div></div>
    </div>
  </div>`;

  const kapat = () => { root.innerHTML = ''; };
  $('docClose').onclick = () => { kapat(); setTimeout(() => URL.revokeObjectURL(res.url), 1500); };
  $('docDownload').onclick = () => downloadObjectUrl(res.url, dosyaAdi);

  const body = $('docBody');
  loadMammoth()
    .then(mammoth => res.blob.arrayBuffer().then(ab => mammoth.convertToHtml({ arrayBuffer: ab })))
    .then(out => {
      const html = (out && out.value ? out.value : '').trim();
      body.innerHTML = html || '<div class="hint">Belge boş görünüyor.</div>';
    })
    .catch(() => {
      body.innerHTML = '<div class="hint">Word belgesi tarayıcıda görüntülenemedi. ' +
        'Yukarıdaki <b>⬇ İndir</b> düğmesiyle bilgisayarınıza indirebilirsiniz.</div>';
    });
}

/* ---------------- Yazdırma ---------------- */

// İmza kutuları: satır başına kutu sayısı kullanıcıdan alınır (boşsa kutu sayısı
// iki satıra eşit bölünür). Kutular esnemez; son satır üsttekilere göre ortalanır.
const IMZA_ETIKETI = 'SERVİS SORUMLUSU';

function imzaSatirlari(n, satirBasina) {
  if (!n) return [];
  // Kullanıcı satır başına kutu verdiyse o kullanılır. Verilmediyse otomatik:
  // 4'e kadar tek satır, sonrası dengeli bölünür (6 → 3+3, 5 → 3+2, 8 → 4+4).
  const kolon = satirBasina > 0
    ? Math.min(n, satirBasina)
    : (n <= 4 ? n : Math.ceil(n / Math.max(2, Math.ceil(n / 5))));
  const genis = `width:calc((100% - ${(kolon - 1) * 8}px) / ${kolon});`;
  const satirlar = [];
  let i = 0;
  while (i < n) {
    const adet = Math.min(kolon, n - i);
    let html = '';
    for (let k = 0; k < adet; k++, i++) {
      // Etiket yalnızca ilk kutuda yazar; diğerleri boş imza alanıdır.
      const lbl = i === 0 ? `<span class="lbl">${IMZA_ETIKETI}</span>` : '';
      html += `<div class="signature-box" style="${genis}">${lbl}<div class="sub">İmza / Kaşe</div></div>`;
    }
    satirlar.push(`<div class="sig-row">${html}</div>`);
  }
  return satirlar;
}

$('printBtn').onclick = () => {
  const sigN = Math.max(0, parseInt($('sigCount').value, 10) || 0);
  const sigPerRow = parseInt($('sigPerRow').value, 10) || 0;
  const rows = [];

  for (const m of STATE.materials) {
    const v = STATE.requests[m.key] ? STATE.requests[m.key][STATE.selectedServiceId] : undefined;
    if (!v) continue;
    rows.push({ ...m, miktar: Number(v) });
  }
  if (!rows.length) return toast('İstek yok');
  rows.sort((a, b) => (a.tanim || '').localeCompare(b.tanim || '', 'tr'));

  const rowsHtml = rows.map((r, i) => `<tr>
    <td style="text-align:center;">${i + 1}</td><td>${esc(r.sutKodu)}</td><td>${esc(r.tasinirKodu)}</td><td>${esc(r.tanim)}</td>
    <td style="text-align:center;">ADET</td><td style="text-align:right;">${fmt(r.miktar)}</td>
  </tr>`);

  const sigRows = imzaSatirlari(sigN, sigPerRow);

  const printSvcName = String((STATE.service && STATE.service.name) || '').trim() || 'Servis';
  const printKisi = (STATE.pub && STATE.pub.kisi) || null;
  const printAlt = printKisi ? [printKisi.brans, printKisi.birim].filter(Boolean).join(' · ') : '';
  const t = taahhutBilgi(rows.length);
  const donemAd = (STATE.donem && STATE.donem.ad) || '';
  const kalemSatiri = `Toplam ${rows.length} kalem malzeme` + (t.ay ? ` · ${t.ay} aylık ihtiyaç` : '') +
    (donemAd ? ` · ${donemAd}` : '');

  // Toplam satırı tablonun son satırı olarak verilir; böylece yalnızca bir kez,
  // tablonun bittiği sayfada görünür.
  rowsHtml.push(`<tr class="sum-row"><td colspan="6" style="text-align:center;">${esc(kalemSatiri)}</td></tr>`);

  const sonuc = sayfaliYazdir({
    baslik: `${printSvcName} — Talep Listesi`,
    yon: $('printYon').value,
    header: `<div class="print-header">
      <h3>T.C. SAĞLIK BAKANLIĞI — YOZGAT ŞEHİR HASTANESİ</h3>
      <p><b>${esc(printSvcName)}</b>${printAlt ? ` — ${esc(printAlt)}` : ''} — A Grubu Tıbbi Sarf Malzeme İsteği</p>
      <p>${esc(donemAd)}${t.ay ? ` · ${esc(t.ay + ' aylık ihale')}` : ''} · Tarih: ${new Date().toLocaleDateString('tr-TR')}</p>
      <div class="hr"></div>
    </div>`,
    tableHead: '<tr><th>#</th><th>SutKodu</th><th>Taşınır Kodu</th><th>Malzeme Tanımı</th><th>Birim</th><th>Miktar</th></tr>',
    rows: rowsHtml,
    // Taahhüt metni ve imza satırları: sığdıkça aynı sayfada kalır, sığmazsa
    // birlikte sonraki sayfaya geçer. Taahhüt her zaman ilk imza satırıyla aynı
    // sayfadadır (neye taahhüt verildiği görünsün); sonraki satırlar sayfaya yayılır.
    blocks: [
      { grup: 'imza', html: `<div class="taahhut-print">
        <div class="taahhut-print-h">TAAHHÜT</div>
        <p>${esc(t.metin)}</p>
      </div>` },
      ...sigRows.map(html => ({ grup: 'imza', html }))
    ],
    altBilgi: `${esc(printSvcName)} · ${esc(donemAd)} · ${rows.length} kalem`,
    css: `
      body { font-size: 12px; }
      table.pd { font-size: 12px; }
      table.pd th, table.pd td { border: 1px solid #333; padding: 4px 6px; text-align: left; vertical-align: top; }
      table.pd th { background: #1e40af; color: #fff; }
      table.pd .sum-row td { background: #fef3c7; font-weight: 700; }
      .signature-box { border: 1.5px solid #334155; border-radius: 6px; height: 110px;
        flex: none; padding: 8px; position: relative; background: #fff; }
      .signature-box .lbl { position: absolute; top: 4px; left: 8px; font-size: 10px; font-weight: 700; color: #475569; }
      .signature-box .sub { position: absolute; bottom: 6px; left: 8px; right: 8px; font-size: 10px;
        color: #64748b; border-top: 1px dashed #cbd5e1; padding-top: 3px; }
      .sig-row { display: flex; gap: 8px; justify-content: center; padding-top: 8px; }
      .print-header { text-align: center; padding-bottom: 5px; }
      .print-header h3 { margin: 0; font-size: 15px; }
      .print-header p { margin: 2px 0; font-size: 12px; }
      .hr { border-top: 2px solid #0f172a; margin-top: 4px; }
      .taahhut-print { padding: 9px 11px; border: 1.2px solid #94a3b8; border-radius: 6px;
        background: #f8fafc; margin-bottom: 2px; }
      .taahhut-print-h { font-size: 10px; font-weight: 700; letter-spacing: .6px; color: #475569; margin-bottom: 3px; }
      .taahhut-print p { margin: 0; font-size: 11.5px; line-height: 1.55; text-align: justify; }
    `
  });

  if (sonuc === 'blocked') toast('Yazdırma penceresi engellendi');
};

/* ---------------- Kullanım kılavuzu ---------------- */

const KILAVUZ_ANAHTAR = 'dmoServisKilavuzGoruldu';

function kilavuzGoruldu() {
  try { return localStorage.getItem(KILAVUZ_ANAHTAR) === '1'; } catch (e) { return true; }
}

function kilavuzIsaretle() {
  try { localStorage.setItem(KILAVUZ_ANAHTAR, '1'); } catch (e) { /* yoksay */ }
}

// İlk girişte kısa bilgilendirme şeridi gösterilir; "Anladım" ile bir daha çıkmaz.
function guideGoster() {
  const el = $('guideBanner');
  if (el) el.classList.toggle('hidden', kilavuzGoruldu());
}

function kilavuzAc() {
  const root = $('modalRoot');
  const liste = String((STATE.donem && STATE.donem.ad) || '').trim();
  const listeTxt = liste ? `<b>${esc(liste)}</b>` : '<b>—</b>';

  root.innerHTML = `<div class="modal-backdrop">
    <div class="modal modal-guide">
      <h3>❓ Nasıl Kullanılır</h3>
      <ol class="guide-steps">
        <li><b>Listeyi seçin.</b> Üstteki <b>Liste</b> kutusunda çalıştığınız ihale listesi görünür: ${listeTxt}.
            Link birden fazla listeye bağlıysa buradan geçiş yapabilirsiniz; her liste için ayrı link almanız gerekmez.</li>
        <li><b>Malzemeyi bulun.</b> <b>📋 Malzeme Listesi</b> sekmesinde <b>Branş</b> filtresini ve arama kutusunu kullanın.</li>
        <li><b>Miktar girin.</b> Satırdaki <b>➕ Ekle</b> düğmesine basın, adedi yazıp <b>Onayla</b> deyin.
            Şartname varsa <b>📄</b> düğmesiyle açabilirsiniz.</li>
        <li><b>İsteklerinizi görün.</b> Girdiğiniz kalemler <b>✅ İsteklerim</b> sekmesinde tarih/saat ile listelenir.</li>
        <li><b>Düzeltin.</b> İsteklerim'de <b>✏️</b> ile miktarı güncelleyin, <b>🗑</b> ile silin.</li>
        <li><b>Yazdırın.</b> <b>🖨️ Yazdır</b> ile taahhüt metni ve imza alanlı listeyi alın.
            Üstteki <b>Yön</b>, <b>İmza</b> ve <b>Satırdaki kutu</b> alanlarıyla çıktıyı ayarlayın.</li>
      </ol>
      <div class="guide-note">ℹ️ Girdiğiniz miktarlar yönetici panelinde anında görünür.
        Değişiklikler yalnızca seçili listeye (${listeTxt}) yazılır.</div>
      <div class="actions">
        <button class="btn" id="guideOk">Anladım</button>
      </div>
    </div>
  </div>`;

  $('guideOk').onclick = () => {
    kilavuzIsaretle();
    const b = $('guideBanner');
    if (b) b.classList.add('hidden');
    root.innerHTML = '';
  };
}

/* ---------------- Olaylar ---------------- */

$('helpBtn').onclick = () => kilavuzAc();
$('guideClose').onclick = () => {
  kilavuzIsaretle();
  $('guideBanner').classList.add('hidden');
};
$('guideDetail').onclick = () => kilavuzAc();

// Başka bir listeye geçiş (link aynı kalır)
$('listSelect').addEventListener('change', async () => {
  const id = $('listSelect').value;
  if (!id || (STATE.donem && STATE.donem.id === id)) return;
  try {
    await listeAc(id);
  } catch (e) {
    toast('Liste açılamadı: ' + (e && e.message ? e.message : e));
  }
});

$('bransSelect').addEventListener('change', renderList);

let _matTimer = null;
$('matFilter').addEventListener('input', () => {
  clearTimeout(_matTimer);
  _matTimer = setTimeout(renderList, 220);
});
$('matFilter').addEventListener('keydown', e => {
  if (e.key === 'Enter') { clearTimeout(_matTimer); renderList(); }
});

$('changeSvcBtn').onclick = () => {
  if (unsubscribe) { unsubscribe(); unsubscribe = null; }
  try { history.replaceState(null, '', '/service.html'); } catch (e) { /* yoksay */ }
  STATE.token = '';
  showTokenPanel();
};

$('manualTokenBtn').onclick = () => {
  const t = extractToken($('manualToken').value);
  if (!t) { $('manualTokenMsg').textContent = 'Geçerli bir link veya kod girin.'; return; }
  $('manualToken').value = '';
  $('manualTokenMsg').textContent = '';
  STATE.token = t;
  try { history.replaceState(null, '', '/service.html?token=' + encodeURIComponent(t)); } catch (e) { /* yoksay */ }
  loadService();
};

$('manualToken').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('manualTokenBtn').click();
});

$('errorRetryBtn').onclick = () => {
  STATE.token = '';
  try { history.replaceState(null, '', '/service.html'); } catch (e) { /* yoksay */ }
  showTokenPanel();
};

/* ---------------- Başlangıç ---------------- */

function boot() {
  if (!configured) { showSetup(); return; }

  const token = cleanToken(tokenFromLocation());
  STATE.token = token;
  if (!token) { showTokenPanel(); return; }
  loadService();
}

// Sayfa açıkken süre sınırı geçerse tabloyu kilitle (yenileme gerekmesin).
// Banner yalnızca içerik gerçekten değiştiğinde yazılır; her 30 saniyede
// gereksiz DOM yazımı (dolayısıyla yeniden boyama) yapılmaz.
setInterval(() => {
  if (!STATE.pub) return;
  const onceki = STATE.sureKilitli;
  sureDurumGuncelle();
  if (onceki === STATE.sureKilitli) return;
  if ($('app').classList.contains('hidden') || !STATE.donem) return;
  renderList();
  renderMy();
}, 30000);

boot();
