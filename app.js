/**
 * ============================================================================
 * APLICAÇÃO PRINCIPAL (app.js)
 * Base de Conhecimento Fiscal — NF-e / NFC-e, NFS-e Nacional, MDF-e e CT-e
 * ============================================================================
 */

let rejections = [];
let currentModalidade = 'NF-e / NFC-e';
let currentNT = 'TODAS';
let currentCat = 'TODOS';
let renderLimit = 60;

// Estado de edição da Orientação ao Cliente (Suporte)
let editingSupportRuleId = null;
let selectedRteImage = null;

// Estado do Upload e Varredura de Nota Técnica / PDF
let pendingNtFile = null;
let scannedNewCandidates = [];

/* ==========================================================================
   0. Repositório Local de PDFs de Notas Técnicas (IndexedDB)
   ========================================================================== */
const PdfLibraryDB = (() => {
  const DB_NAME = 'FiscalNtPdfLibraryDB';
  const STORE = 'pdfs';

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePdf(file, modalidade, ntLabel, rulesAdded) {
    const buffer = await file.arrayBuffer();
    const db = await open();
    const record = {
      id: `pdf_${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`,
      name: file.name,
      ntLabel: ntLabel || file.name,
      modalidade,
      size: file.size,
      uploadedAt: new Date().toLocaleString('pt-BR'),
      rulesAdded,
      blob: new Blob([buffer], { type: 'application/pdf' })
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return record;
  }

  async function listPdfs() {
    try {
      const db = await open();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, 'readonly');
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => resolve((req.result || []).reverse());
        req.onerror = () => reject(req.error);
      });
    } catch (e) {
      return [];
    }
  }

  async function deletePdf(id) {
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  return { savePdf, listPdfs, deletePdf };
})();

/* ==========================================================================
   1. Inicialização & Tema (Modo Claro / Modo Escuro)
   ========================================================================== */
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  setupRichTextEditors();
  setupNtUploadDropzone();

  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  }

  rejections = await window.FiscalDB.loadRules();
  updateTabCounters();
  await refreshSavedPdfsCounter();
  rebuildFilterChips();
  renderCards();

  const searchInput = document.getElementById('searchInput');
  searchInput.addEventListener('input', () => {
    renderLimit = 60;
    renderCards();
  });
});

function initTheme() {
  const savedTheme = localStorage.getItem('fiscal_rt_theme') || 'light';
  const isDark = savedTheme === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

  const toggle = document.getElementById('themeToggle');
  const label = document.getElementById('themeLabel');
  if (toggle) toggle.checked = isDark;
  if (label) label.textContent = isDark ? 'Modo Escuro' : 'Modo Claro';
}

function toggleTheme(checkbox) {
  const isDark = checkbox.checked;
  const theme = isDark ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('fiscal_rt_theme', theme);
  const label = document.getElementById('themeLabel');
  if (label) label.textContent = isDark ? 'Modo Escuro' : 'Modo Claro';
}

function showToast(message) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s ease';
    setTimeout(() => toast.remove(), 300);
  }, 3800);
}

/* ==========================================================================
   2. Persistência e Sincronização Online (GitHub Pages / API + Local)
   ========================================================================== */
async function persistDatabase(toastMsg, commitMessage) {
  const result = await window.FiscalDB.saveRules(rejections, {
    commitMessage: commitMessage || toastMsg || 'Atualização da base fiscal'
  });
  rejections = result.rules;
  updateTabCounters();
  updateDbSyncStatus();

  if (result.cloudPublished) {
    showToast(`☁️ ${toastMsg || 'Salvo'} (Publicado online para todos os usuários!)`);
  } else if (result.cloudError) {
    showToast(`⚠️ Salvo localmente, mas falhou ao publicar no GitHub: ${result.cloudError}`);
  } else if (toastMsg) {
    const hasGh = window.FiscalDB.hasGitHubPushConfigured();
    showToast(hasGh ? toastMsg : `${toastMsg} (Salvo localmente — publique no GitHub para outros usuários)`);
  }
}

function hasPendingLocalChanges() {
  return rejections.some(r => Boolean(r.localPending));
}

function updateDbSyncStatus() {
  const statusEl = document.getElementById('dbStatusText');
  const pendingBanner = document.getElementById('pendingCloudBanner');
  const btnPushNow = document.getElementById('btnPushCloudNow');
  if (!statusEl) return;

  const ghConfigured = window.FiscalDB.hasGitHubPushConfigured();
  const cfg = window.FiscalDB.getGitHubConfig();
  const meta = window.FiscalDB.getSyncMeta();
  const pendingCount = rejections.filter(r => r.localPending).length;

  if (btnPushNow) {
    btnPushNow.style.display = ghConfigured ? 'inline-flex' : 'none';
  }

  if (pendingBanner) {
    pendingBanner.classList.toggle('visible', pendingCount > 0 && !ghConfigured);
  }

  if (ghConfigured) {
    const pendText = pendingCount > 0 ? ` • <strong>${pendingCount} pendente(s) de envio</strong>` : '';
    statusEl.innerHTML = `<span class="status-dot cloud"></span>Conectado ao GitHub <strong>${escapeHtml(cfg.owner)}/${escapeHtml(cfg.repo)}</strong> (${rejections.length} regras)${pendText}`;
  } else if (window.FiscalDB.hasLinkedFile()) {
    statusEl.innerHTML = `<span class="status-dot"></span> Vinculado ao arquivo local <strong>${escapeHtml(window.FiscalDB.getLinkedFileName())}</strong> (${rejections.length} regras)`;
  } else if (meta.remoteAvailable) {
    statusEl.innerHTML = `<span class="status-dot${pendingCount > 0 ? ' warning' : ''}"></span>Base online sincronizada (${rejections.length} regras${meta.lastSyncedAt ? ` às ${meta.lastSyncedAt}` : ''}) — configure <strong>☁️ Sync GitHub</strong> para gravar alterações na URL`;
  } else {
    statusEl.innerHTML = `<span class="status-dot${pendingCount > 0 ? ' warning' : ''}"></span>Banco ativo (${rejections.length} regras) — clique em <strong>☁️ Configurar Sync GitHub</strong> para gravar direto na URL`;
  }
}

function downloadUpdatedDataJson() {
  window.FiscalDB.downloadDataJson(rejections);
  showToast('Arquivo data.json atualizado baixado! Envie-o para a raiz do seu repositório GitHub.');
}

async function forceReloadFromCloud() {
  try {
    showToast('🔄 Buscando atualizações mais recentes do servidor/GitHub...');
    rejections = await window.FiscalDB.loadRules();
    updateTabCounters();
    rebuildFilterChips();
    renderCards();
    showToast(`✅ Base sincronizada com sucesso (${rejections.length} regras)!`);
  } catch (err) {
    alert('Erro ao atualizar da nuvem: ' + (err.message || err));
  }
}

function openGitHubConfigModal() {
  const cfg = window.FiscalDB.getGitHubConfig();
  document.getElementById('ghOwner').value = cfg.owner || '';
  document.getElementById('ghRepo').value = cfg.repo || '';
  document.getElementById('ghBranch').value = cfg.branch || 'main';
  document.getElementById('ghPath').value = cfg.path || 'data.json';
  document.getElementById('ghToken').value = cfg.token || '';
  document.getElementById('ghAutoPublish').checked = cfg.autoPublish !== false;
  document.getElementById('ghConfigModalBackdrop').classList.add('open');
}

function closeGitHubConfigModal() {
  document.getElementById('ghConfigModalBackdrop').classList.remove('open');
}

function clearGitHubToken() {
  const cfg = window.FiscalDB.getGitHubConfig();
  window.FiscalDB.saveGitHubConfig({ ...cfg, token: '' });
  document.getElementById('ghToken').value = '';
  updateDbSyncStatus();
  showToast('Token do GitHub removido deste navegador.');
}

async function saveGitHubConfigForm(event) {
  event.preventDefault();
  const btn = document.getElementById('btnSaveGhConfig');
  const cfg = window.FiscalDB.saveGitHubConfig({
    owner: document.getElementById('ghOwner').value,
    repo: document.getElementById('ghRepo').value,
    branch: document.getElementById('ghBranch').value,
    path: document.getElementById('ghPath').value,
    token: document.getElementById('ghToken').value,
    autoPublish: document.getElementById('ghAutoPublish').checked
  });

  updateDbSyncStatus();

  if (!cfg.token) {
    closeGitHubConfigModal();
    showToast('Repositório configurado para leitura em tempo real (sem token de gravação).');
    return;
  }

  btn.disabled = true;
  btn.textContent = '⏳ Testando e publicando no GitHub...';
  try {
    rejections = await window.FiscalDB.publishToGitHub(
      rejections,
      `Sincronização inicial da base fiscal (${rejections.length} regras)`
    );
    updateTabCounters();
    updateDbSyncStatus();
    closeGitHubConfigModal();
    showToast('☁️ Conectado e publicado no GitHub! Todos os usuários da URL já recebem as atualizações.');
  } catch (err) {
    alert('Não foi possível gravar no GitHub:

' + (err.message || err) + '

Verifique se o Usuário, Repositório, Branch (ex: main) e a permissão "Contents: Read and write" do Token estão corretos.');
  } finally {
    btn.disabled = false;
    btn.textContent = '💾 Salvar e Testar Publicação';
  }
}

async function pushDatabaseToGitHubNow() {
  if (!window.FiscalDB.hasGitHubPushConfigured()) {
    openGitHubConfigModal();
    return;
  }
  const btn = document.getElementById('btnPushCloudNow');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Publicando...';
  }
  try {
    rejections = await window.FiscalDB.publishToGitHub(
      rejections,
      `Publicação manual da base fiscal (${rejections.length} regras)`
    );
    updateTabCounters();
    updateDbSyncStatus();
    showToast('☁️ Base publicada com sucesso no GitHub para todos os usuários da URL!');
  } catch (err) {
    alert('Falha ao publicar no GitHub: ' + (err.message || err));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🚀 Publicar na URL Agora';
    }
  }
}

async function linkDatabaseFile() {
  try {
    const fileName = await window.FiscalDB.linkPhysicalDatabaseFile(rejections);
    updateDbSyncStatus();
    showToast(`Arquivo "${fileName}" vinculado e atualizado!`);
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    if (err && err.message === 'UNSUPPORTED_FS_API') {
      alert('Seu navegador não suporta gravação direta em arquivo local (disponível no Chrome/Edge). Use o botão "Baixar database.js Atualizado".');
    } else {
      alert('Não foi possível vincular o arquivo: ' + (err.message || err));
    }
  }
}

function downloadUpdatedDatabaseJs() {
  window.FiscalDB.downloadDatabaseJs(rejections);
  showToast('Arquivo database.js atualizado baixado!');
}

function exportJSON() {
  const blob = new Blob([JSON.stringify(rejections, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'base_completa_rejeicoes_dfe_2026.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('Base exportada em JSON!');
}

function importJSON(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async function (e) {
    try {
      const imported = JSON.parse(e.target.result);
      if (Array.isArray(imported)) {
        rejections = imported.map(r => ({ ...r, updatedAt: r.updatedAt || Date.now(), localPending: true }));
        await persistDatabase(`Base JSON carregada (${rejections.length} regras)!`, `Importação de base JSON (${imported.length} regras)`);
        rebuildFilterChips();
        renderCards();
      } else {
        alert('O arquivo JSON não contém uma lista válida de regras.');
      }
    } catch (err) {
      alert('Erro ao ler o arquivo JSON.');
    } finally {
      event.target.value = '';
    }
  };
  reader.readAsText(file);
}

async function resetDefault() {
  if (confirm('Deseja restaurar o banco para as regras oficiais padrão (NF-e/NFC-e, NFS-e Nacional, MDF-e e CT-e)?')) {
    rejections = window.FiscalDB.getInitialRules();
    await persistDatabase('Base padrão restaurada com sucesso!');
    rebuildFilterChips();
    renderCards();
  }
}

/* ==========================================================================
   3. Listagem, Isolamento por Aba (NF-e, NFS-e, MDF-e, CT-e) e Filtros
   ========================================================================== */
function getModalityStyle(modalidade) {
  if (modalidade === 'NFS-e Nacional') {
    return {
      tab: 'active-nfse',
      card: 'card-nfse',
      badge: 'code-badge-nfse',
      tag: 'tag-mod-nfse',
      prefix: 'nfse',
      display: 'NFS-e Nacional (Serviços)'
    };
  }
  if (modalidade === 'MDF-e') {
    return {
      tab: 'active-mdfe',
      card: 'card-mdfe',
      badge: 'code-badge-mdfe',
      tag: 'tag-mod-mdfe',
      prefix: 'mdfe',
      display: 'MDF-e (Manifesto)'
    };
  }
  if (modalidade === 'CT-e') {
    return {
      tab: 'active-cte',
      card: 'card-cte',
      badge: 'code-badge-cte',
      tag: 'tag-mod-cte',
      prefix: 'cte',
      display: 'CT-e (Conhecimento de Transporte)'
    };
  }
  return {
    tab: 'active',
    card: '',
    badge: '',
    tag: '',
    prefix: 'nfe',
    display: 'NF-e / NFC-e (Produtos)'
  };
}

function matchesSelectedModality(item, selectedMod) {
  if (selectedMod === 'TODAS') return true;
  return item.modalidade === selectedMod;
}

function updateTabCounters() {
  const countNfe = rejections.filter(r => r.modalidade === 'NF-e / NFC-e').length;
  const countNfse = rejections.filter(r => r.modalidade === 'NFS-e Nacional').length;
  const countMdfe = rejections.filter(r => r.modalidade === 'MDF-e').length;
  const countCte = rejections.filter(r => r.modalidade === 'CT-e').length;

  const tabNfe = document.getElementById('tabNfe');
  const tabNfse = document.getElementById('tabNfse');
  const tabMdfe = document.getElementById('tabMdfe');
  const tabCte = document.getElementById('tabCte');
  const tabAll = document.getElementById('tabAll');

  if (tabNfe) tabNfe.textContent = `NF-e / NFC-e (Produtos — ${countNfe})`;
  if (tabNfse) tabNfse.textContent = `NFS-e Nacional (Serviços — ${countNfse})`;
  if (tabMdfe) tabMdfe.textContent = `MDF-e (Manifesto — ${countMdfe})`;
  if (tabCte) tabCte.textContent = `CT-e (Conhecimento de Transporte — ${countCte})`;
  if (tabAll) tabAll.textContent = `Todas as Modalidades (${rejections.length})`;
  updateDbSyncStatus();
}

function setModalidade(mod, btn) {
  currentModalidade = mod;
  currentNT = 'TODAS';
  currentCat = 'TODOS';
  renderLimit = 60;
  document.querySelectorAll('.tab-btn').forEach(b => {
    b.classList.remove('active', 'active-nfse', 'active-cte', 'active-mdfe');
  });
  const st = getModalityStyle(mod);
  btn.classList.add(mod === 'TODAS' ? 'active' : st.tab);
  document.getElementById('modeHint').textContent =
    'Modalidade ativa: ' + (mod === 'TODAS' ? 'Todas as Modalidades' : st.display);
  rebuildFilterChips();
  renderCards();
}

function rebuildFilterChips() {
  // Filtra estritamente apenas as regras da aba ativa para montar os chips de Manual/NT e Tema
  const subset = rejections.filter(r => matchesSelectedModality(r, currentModalidade));

  const nts = [...new Set(subset.map(r => r.nt).filter(Boolean))];
  const cats = [...new Set(subset.map(r => r.categoria).filter(Boolean))];

  const ntContainer = document.getElementById('ntFiltersContainer');
  ntContainer.innerHTML = '';
  const ntLabel = document.createElement('span');
  ntLabel.className = 'filter-label';
  ntLabel.textContent = 'Manual / NT:';
  ntContainer.appendChild(ntLabel);

  ['TODAS', ...nts].forEach(nt => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-chip' + (currentNT === nt ? ' active' : '');
    btn.textContent = nt === 'TODAS' ? 'Todas' : nt;
    btn.addEventListener('click', () => setNT(nt));
    ntContainer.appendChild(btn);
  });

  const catContainer = document.getElementById('catFiltersContainer');
  catContainer.innerHTML = '';
  const catLabel = document.createElement('span');
  catLabel.className = 'filter-label';
  catLabel.textContent = 'Tema:';
  catContainer.appendChild(catLabel);

  ['TODOS', ...cats].forEach(cat => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'filter-chip' + (currentCat === cat ? ' active' : '');
    btn.textContent = cat === 'TODOS' ? 'Todos' : cat;
    btn.addEventListener('click', () => setCat(cat));
    catContainer.appendChild(btn);
  });
}

function setNT(nt) {
  currentNT = nt;
  renderLimit = 60;
  rebuildFilterChips();
  renderCards();
}

function setCat(cat) {
  currentCat = cat;
  renderLimit = 60;
  rebuildFilterChips();
  renderCards();
}

function stripHtmlForSearch(raw) {
  if (!raw) return '';
  const withoutDataUris = String(raw).replace(/data:image\/[^"'\s>]+/gi, '');
  return withoutDataUris.replace(/<[^>]+>/g, ' ').toLowerCase();
}

function formatSupportHtml(solucao) {
  if (!solucao) return '<em>Sem orientação cadastrada.</em>';
  const str = String(solucao);
  const hasRichTags = /<(b|strong|i|em|u|ul|ol|li|p|br|div|img|span|code)\b/i.test(str);
  if (hasRichTags) {
    return sanitizeRichHtml(str);
  }
  return escapeHtml(str).replace(/\n/g, '<br>');
}

function sanitizeRichHtml(dirtyHtml) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(dirtyHtml, 'text/html');
  const allowedTags = new Set([
    'B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI',
    'P', 'BR', 'DIV', 'SPAN', 'IMG', 'CODE', 'A'
  ]);

  function cleanNode(node) {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        if (!allowedTags.has(child.tagName)) {
          const text = document.createTextNode(child.textContent || '');
          node.replaceChild(text, child);
          continue;
        }
        const attrs = Array.from(child.attributes);
        for (const attr of attrs) {
          const name = attr.name.toLowerCase();
          if (child.tagName === 'IMG' && (name === 'src' || name === 'alt' || name === 'style' || name === 'width')) {
            if (name === 'src' && !/^(data:image\/|https?:\/\/|blob:)/i.test(attr.value.trim())) {
              child.removeAttribute('src');
            }
            continue;
          }
          if (child.tagName === 'A' && name === 'href' && /^https?:\/\//i.test(attr.value.trim())) {
            child.setAttribute('target', '_blank');
            child.setAttribute('rel', 'noopener noreferrer');
            continue;
          }
          child.removeAttribute(attr.name);
        }
        if (child.tagName === 'IMG') {
          child.setAttribute('onclick', 'openLightbox(this.src)');
          child.setAttribute('title', 'Clique para ampliar a imagem');
        }
        cleanNode(child);
      }
    }
  }

  cleanNode(doc.body);
  return doc.body.innerHTML;
}

function renderCards() {
  const query = document.getElementById('searchInput').value.toLowerCase().trim();
  const container = document.getElementById('cardsContainer');
  const loadMoreWrap = document.getElementById('loadMoreContainer');

  const modalitySubset = rejections.filter(r => matchesSelectedModality(r, currentModalidade));

  const filtered = modalitySubset.filter(item => {
    const matchesNT = currentNT === 'TODAS' || item.nt === currentNT;
    const matchesCat = currentCat === 'TODOS' || item.categoria === currentCat;
    if (!matchesNT || !matchesCat) return false;
    if (!query) return true;
    return (
      (item.codigo && item.codigo.toLowerCase().includes(query)) ||
      (item.rv && item.rv.toLowerCase().includes(query)) ||
      (item.descricao && item.descricao.toLowerCase().includes(query)) ||
      (item.regra && item.regra.toLowerCase().includes(query)) ||
      (item.manual && item.manual.toLowerCase().includes(query)) ||
      (item.nt && item.nt.toLowerCase().includes(query)) ||
      (item.categoria && item.categoria.toLowerCase().includes(query)) ||
      stripHtmlForSearch(item.solucao).includes(query)
    );
  });

  const totalMod = modalitySubset.length;
  const shown = filtered.slice(0, renderLimit);

  document.getElementById('resultCount').textContent =
    `${filtered.length} ${filtered.length === 1 ? 'rejeição encontrada' : 'rejeições encontradas'} (de ${totalMod} nesta aba)`;

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3>Nenhuma rejeição encontrada${query ? ` para "${escapeHtml(query)}"` : ''} nesta aba</h3>
        <p style="margin-top: 0.5rem;">
          Verifique se está na aba correspondente (<strong>NF-e / NFC-e</strong>, <strong>NFS-e Nacional</strong>, <strong>MDF-e (Manifesto)</strong> ou <strong>CT-e (Conhecimento de Transporte)</strong>) ou limpe os filtros.
        </p>
      </div>
    `;
    loadMoreWrap.innerHTML = '';
    return;
  }

  container.innerHTML = shown.map(item => {
    const st = getModalityStyle(item.modalidade);
    const safeId = escapeAttr(item.id);
    return `
      <article class="card ${st.card}">
        <div class="card-header">
          <div class="code-title">
            <span class="code-badge ${st.badge}">${escapeHtml(item.codigo)}</span>
            ${item.rv ? `<span class="rv-badge">${escapeHtml(item.rv)}</span>` : ''}
            <span class="rejection-title">${escapeHtml(item.descricao)}</span>
          </div>
          <div class="badges-right">
            <span class="tag ${st.tag}">${escapeHtml(st.display)}</span>
            <span class="tag tag-nt">${escapeHtml(item.nt)}</span>
            <span class="tag">${escapeHtml(item.categoria)}</span>
          </div>
        </div>
        <div class="card-body">
          <div class="info-block">
            <strong>Regra de Validação</strong>
            <div class="info-text">${escapeHtml(item.regra)}</div>
          </div>
          <div class="info-block">
            <strong>Manual / Localização</strong>
            <div class="info-text">${escapeHtml(item.manual)}</div>
          </div>
          <div class="solution-box">
            <div class="solution-header">
              <strong>Orientação ao Cliente (Suporte)</strong>
              <button type="button" class="btn-edit-support" onclick="openSupportEditor('${safeId}')">
                ✏️ Editar Orientação
              </button>
            </div>
            <div class="solution-content">${formatSupportHtml(item.solucao)}</div>
          </div>
        </div>
      </article>
    `;
  }).join('');

  if (filtered.length > renderLimit) {
    loadMoreWrap.innerHTML = `<button type="button" class="btn btn-outline" onclick="loadMore()">Mostrar mais (${filtered.length - renderLimit} restantes)</button>`;
  } else {
    loadMoreWrap.innerHTML = '';
  }
}

function loadMore() {
  renderLimit += 100;
  renderCards();
}

function escapeHtml(text) {
  if (!text) return '';
  return text.toString().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(text) {
  if (!text) return '';
  return text.toString().replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function openLightbox(src) {
  if (!src) return;
  document.getElementById('lightboxImg').src = src;
  document.getElementById('lightboxBackdrop').classList.add('open');
}

function closeLightbox() {
  document.getElementById('lightboxBackdrop').classList.remove('open');
  document.getElementById('lightboxImg').src = '';
}

/* ==========================================================================
   4. Editor Rich Text (Negrito, Itálico, Sublinhado, Listas e Imagens)
   ========================================================================== */
function setupRichTextEditors() {
  document.querySelectorAll('.rte-editor').forEach(editor => {
    editor.addEventListener('paste', async (e) => {
      const items = (e.clipboardData || window.clipboardData)?.items || [];
      for (const item of items) {
        if (item.type && item.type.startsWith('image/')) {
          e.preventDefault();
          const file = item.getAsFile();
          if (file) await insertImageFileIntoEditor(file, editor);
          return;
        }
      }
    });

    editor.addEventListener('dragover', (e) => e.preventDefault());
    editor.addEventListener('drop', async (e) => {
      const files = e.dataTransfer?.files || [];
      const imgFiles = Array.from(files).filter(f => f.type.startsWith('image/'));
      if (imgFiles.length > 0) {
        e.preventDefault();
        for (const imgFile of imgFiles) {
          await insertImageFileIntoEditor(imgFile, editor);
        }
      }
    });

    editor.addEventListener('click', (e) => {
      clearSelectedRteImage();
      if (e.target && e.target.tagName === 'IMG') {
        selectedRteImage = e.target;
        selectedRteImage.classList.add('rte-img-selected');
        const controls = editor.closest('.rte-container')?.querySelector('.rte-img-controls');
        if (controls) controls.classList.add('visible');
      }
    });
  });
}

function clearSelectedRteImage() {
  if (selectedRteImage) {
    selectedRteImage.classList.remove('rte-img-selected');
    selectedRteImage = null;
  }
  document.querySelectorAll('.rte-img-controls').forEach(el => el.classList.remove('visible'));
}

function execRteCmd(editorId, command) {
  const editor = document.getElementById(editorId);
  if (!editor) return;
  editor.focus();
  document.execCommand(command, false, null);
}

function triggerRteImageUpload(inputId) {
  const input = document.getElementById(inputId);
  if (input) input.click();
}

async function handleRteImageInput(event, editorId) {
  const files = Array.from(event.target.files || []);
  const editor = document.getElementById(editorId);
  if (!editor || files.length === 0) return;
  for (const file of files) {
    if (file.type.startsWith('image/')) {
      await insertImageFileIntoEditor(file, editor);
    }
  }
  event.target.value = '';
}

function compressAndReadImage(file, maxWidth = 1100, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        let width = img.width;
        let height = img.height;
        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const dataUrl = mime === 'image/png'
          ? canvas.toDataURL('image/png')
          : canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.onerror = reject;
      img.src = ev.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function insertImageFileIntoEditor(file, editor) {
  try {
    const dataUrl = await compressAndReadImage(file);
    editor.focus();
    const imgHtml = `<img src="${dataUrl}" alt="Imagem de orientação ao suporte" style="max-width: 100%;" />`;
    document.execCommand('insertHTML', false, imgHtml + '<p><br></p>');
  } catch (err) {
    alert('Não foi possível processar a imagem selecionada.');
  }
}

function resizeSelectedRteImage(widthPercent) {
  if (!selectedRteImage) return;
  selectedRteImage.style.width = widthPercent;
  selectedRteImage.style.maxWidth = '100%';
}

function removeSelectedRteImage() {
  if (!selectedRteImage) return;
  selectedRteImage.remove();
  clearSelectedRteImage();
}

/* ==========================================================================
   5. Modal de Edição da Orientação ao Cliente (Suporte)
   ========================================================================== */
function openSupportEditor(ruleId) {
  const rule = rejections.find(r => r.id === ruleId);
  if (!rule) return;

  editingSupportRuleId = ruleId;
  clearSelectedRteImage();
  const st = getModalityStyle(rule.modalidade);

  const summary = document.getElementById('supportRuleSummary');
  summary.innerHTML = `
    <div style="display:flex; gap:0.45rem; align-items:center; flex-wrap:wrap; margin-bottom:0.3rem;">
      <span class="code-badge ${st.badge}">${escapeHtml(rule.codigo)}</span>
      ${rule.rv ? `<span class="rv-badge">${escapeHtml(rule.rv)}</span>` : ''}
      <span class="tag ${st.tag}">${escapeHtml(st.display)}</span>
      <span class="tag tag-nt">${escapeHtml(rule.nt)}</span>
    </div>
    <strong>${escapeHtml(rule.descricao)}</strong>
  `;

  const editor = document.getElementById('supportRteEditor');
  editor.innerHTML = formatSupportHtml(rule.solucao === 'Sem orientação cadastrada.' ? '' : rule.solucao);

  document.getElementById('supportModalBackdrop').classList.add('open');
  setTimeout(() => editor.focus(), 60);
}

function closeSupportEditor() {
  editingSupportRuleId = null;
  clearSelectedRteImage();
  document.getElementById('supportModalBackdrop').classList.remove('open');
}

async function saveSupportOrientation(event) {
  event.preventDefault();
  if (!editingSupportRuleId) return;

  clearSelectedRteImage();
  const editor = document.getElementById('supportRteEditor');
  const cleanedHtml = sanitizeRichHtml(editor.innerHTML).trim();
  const hasContent = editor.textContent.trim().length > 0 || /<img\b/i.test(cleanedHtml);

  if (!hasContent) {
    alert('Preencha uma orientação ou insira uma imagem antes de salvar.');
    return;
  }

  const idx = rejections.findIndex(r => r.id === editingSupportRuleId);
  if (idx !== -1) {
    rejections[idx] = { ...rejections[idx], solucao: cleanedHtml, updatedAt: Date.now(), localPending: true };
    await persistDatabase('Orientação ao cliente atualizada com sucesso!', `Atualização de orientação de suporte (${rejections[idx].codigo})`);
    renderCards();
  }
  closeSupportEditor();
}

/* ==========================================================================
   6. Modal de Cadastro Manual (+ Nova Regra)
   ========================================================================== */
function openNewRuleModal() {
  clearSelectedRteImage();
  document.getElementById('addForm').reset();
  if (currentModalidade !== 'TODAS') {
    document.getElementById('fModalidade').value = currentModalidade;
  }
  document.getElementById('newRuleRteEditor').innerHTML = '';
  document.getElementById('modalBackdrop').classList.add('open');
}

function closeNewRuleModal() {
  clearSelectedRteImage();
  document.getElementById('modalBackdrop').classList.remove('open');
  document.getElementById('addForm').reset();
  document.getElementById('newRuleRteEditor').innerHTML = '';
}

async function saveRejection(e) {
  e.preventDefault();
  clearSelectedRteImage();

  const modalidade = document.getElementById('fModalidade').value;
  const codigo = document.getElementById('fCodigo').value.trim();
  const rv = document.getElementById('fRv').value.trim();
  const nt = document.getElementById('fNt').value.trim();
  const categoria = document.getElementById('fCategoria').value.trim();
  const descricao = document.getElementById('fDescricao').value.trim();
  const regra = document.getElementById('fRegra').value.trim();
  const manual = document.getElementById('fManual').value.trim();

  const editor = document.getElementById('newRuleRteEditor');
  const solucaoHtml = sanitizeRichHtml(editor.innerHTML).trim();
  const hasSolucao = editor.textContent.trim().length > 0 || /<img\b/i.test(solucaoHtml);

  if (!hasSolucao) {
    alert('Por favor, informe a Orientação Prática ao Cliente (Suporte).');
    editor.focus();
    return;
  }

  const dbIndex = buildExistingDbIndex(rejections, modalidade);
  const candidate = { modalidade, codigo, rv, nt, categoria, descricao, regra, manual, solucao: solucaoHtml };

  if (isRuleAlreadyInDb(candidate, dbIndex)) {
    const proceed = confirm(
      `Atenção: Já existe uma regra cadastrada na aba ${modalidade} com o código "${codigo}"${rv ? ` / RV "${rv}"` : ''}.\n\nDeseja cadastrar mesmo assim?`
    );
    if (!proceed) return;
  }

  const st = getModalityStyle(modalidade);
  const newItem = {
    id: `${st.prefix}_manual_${Date.now()}_${codigo.replace(/[^a-zA-Z0-9]/g, '')}`,
    ...candidate,
    updatedAt: Date.now(),
    localPending: true
  };

  rejections.unshift(newItem);
  await persistDatabase(`Nova rejeição ${codigo} adicionada em ${st.display}!`, `Nova regra ${codigo} (${modalidade})`);
  closeNewRuleModal();

  // Muda para a aba correspondente à regra recém-criada caso esteja em outra aba
  const tabMap = {
    'NF-e / NFC-e': 'tabNfe',
    'NFS-e Nacional': 'tabNfse',
    'MDF-e': 'tabMdfe',
    'CT-e': 'tabCte'
  };
  if (currentModalidade !== 'TODAS' && currentModalidade !== modalidade && tabMap[modalidade]) {
    setModalidade(modalidade, document.getElementById(tabMap[modalidade]));
  } else {
    rebuildFilterChips();
    renderCards();
  }
}

/* ==========================================================================
   7. Biblioteca de PDFs Salvos no Sistema
   ========================================================================== */
async function refreshSavedPdfsCounter() {
  const list = await PdfLibraryDB.listPdfs();
  const badge = document.getElementById('savedPdfsCount');
  if (badge) badge.textContent = list.length;
}

async function openStoredPdfsModal() {
  await renderStoredPdfsList();
  document.getElementById('storedPdfsBackdrop').classList.add('open');
}

function closeStoredPdfsModal() {
  document.getElementById('storedPdfsBackdrop').classList.remove('open');
}

async function renderStoredPdfsList() {
  const list = await PdfLibraryDB.listPdfs();
  const container = document.getElementById('storedPdfsList');
  if (list.length === 0) {
    container.innerHTML = `<div class="empty-state" style="padding:1.8rem;">Nenhum PDF salvo ainda. Ao fazer o upload de uma Nota Técnica em PDF, mantenha a opção de salvar cópia marcada.</div>`;
    return;
  }

  container.innerHTML = list.map(pdf => {
    const st = getModalityStyle(pdf.modalidade);
    return `
      <div class="pdf-library-item">
        <div>
          <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap; margin-bottom:0.2rem;">
            <span class="tag ${st.tag}">${escapeHtml(st.display)}</span>
            <span class="tag tag-nt">${escapeHtml(pdf.ntLabel)}</span>
            <span style="font-size:0.75rem; color:var(--muted);">${(pdf.size / 1024).toFixed(0)} KB • ${escapeHtml(pdf.uploadedAt)}</span>
          </div>
          <strong style="font-size:0.9rem;">📕 ${escapeHtml(pdf.name)}</strong>
        </div>
        <div style="display:flex; gap:0.4rem;">
          <button type="button" class="btn btn-primary btn-sm" onclick="openSavedPdfInTab('${escapeAttr(pdf.id)}')">Abrir PDF</button>
          <button type="button" class="btn btn-outline btn-sm" style="color:var(--danger)" onclick="removeSavedPdf('${escapeAttr(pdf.id)}')">Excluir</button>
        </div>
      </div>
    `;
  }).join('');
}

async function openSavedPdfInTab(id) {
  const list = await PdfLibraryDB.listPdfs();
  const found = list.find(p => p.id === id);
  if (!found || !found.blob) return;
  const url = URL.createObjectURL(found.blob);
  window.open(url, '_blank');
}

async function removeSavedPdf(id) {
  await PdfLibraryDB.deletePdf(id);
  await refreshSavedPdfsCounter();
  await renderStoredPdfsList();
}

/* ==========================================================================
   8. Deduplicação por Modalidade e Extração de PDFs (NF-e, NFS-e, MDF-e, CT-e)
   ========================================================================== */
function expandCodeTokens(codeStr) {
  if (!codeStr) return [];
  const raw = String(codeStr).toUpperCase().trim();
  const tokens = new Set([raw]);
  const parts = raw.split(/[\/,;]+/).map(s => s.trim()).filter(Boolean);
  for (const part of parts) {
    const rangeMatch = part.match(/^(\d{2,4})\s+A\s+(\d{2,4})$/i);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10);
      const end = parseInt(rangeMatch[2], 10);
      if (end >= start && end - start <= 200) {
        for (let n = start; n <= end; n++) tokens.add(String(n));
      }
    } else {
      tokens.add(part.replace(/^REJ\.?\s*/i, '').trim());
    }
  }
  return Array.from(tokens).filter(Boolean);
}

function expandRvTokens(rvStr) {
  if (!rvStr) return [];
  const raw = String(rvStr).toUpperCase().trim();
  const tokens = new Set([raw]);
  const segments = raw.split(/\s+\/\s+|;\s*/).map(s => s.trim()).filter(Boolean);
  for (const seg of segments) {
    tokens.add(seg);
    const slashSuffix = seg.match(/^([0-9A-Z.]+-)(\d+(?:\/\d+)+)$/);
    if (slashSuffix) {
      const prefix = slashSuffix[1];
      slashSuffix[2].split('/').forEach(n => tokens.add(prefix + n));
    }
  }
  return Array.from(tokens).filter(Boolean);
}

function normalizeTextKey(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^rejeicao\s*:\s*/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildExistingDbIndex(allRules, targetModalidade) {
  // Compara apenas dentro da própria modalidade para que cStats comuns (ex: 247, 252) não conflitem entre NF-e, MDF-e e CT-e
  const subset = allRules.filter(r => r.modalidade === targetModalidade);
  const codes = new Set();
  const rvs = new Set();
  const codeRvPairs = new Set();
  const codeDescPairs = new Set();

  for (const item of subset) {
    const cList = expandCodeTokens(item.codigo);
    const rList = expandRvTokens(item.rv);
    const normDesc = normalizeTextKey(item.descricao);

    cList.forEach(c => {
      codes.add(c);
      if (normDesc) codeDescPairs.add(`${c}|${normDesc.slice(0, 60)}`);
    });
    rList.forEach(r => rvs.add(r));
    for (const c of cList) {
      for (const r of rList) {
        codeRvPairs.add(`${c}|${r}`);
      }
    }
  }
  return { codes, rvs, codeRvPairs, codeDescPairs };
}

const SHARED_NFE_CSTATS = new Set(['215', '491', '574', '575']);

function isRuleAlreadyInDb(candidate, dbIndex) {
  const cTokens = expandCodeTokens(candidate.codigo);
  const rTokens = expandRvTokens(candidate.rv);
  const normDesc = normalizeTextKey(candidate.descricao);

  for (const c of cTokens) {
    for (const r of rTokens) {
      if (dbIndex.codeRvPairs.has(`${c}|${r}`)) return true;
    }
  }

  if ((candidate.modalidade === 'CT-e' || candidate.modalidade === 'MDF-e') && rTokens.length > 0) {
    return rTokens.some(r => dbIndex.rvs.has(r));
  }

  if (rTokens.length > 0) {
    if (candidate.modalidade === 'NFS-e Nacional') {
      if (rTokens.some(r => dbIndex.rvs.has(r)) && (cTokens.length === 0 || cTokens.some(c => dbIndex.codes.has(c)))) {
        return true;
      }
    } else if (rTokens.some(r => dbIndex.rvs.has(r))) {
      return true;
    }
  }

  if (cTokens.length > 0) {
    for (const c of cTokens) {
      if (dbIndex.codes.has(c)) {
        if (candidate.modalidade === 'NF-e / NFC-e' && SHARED_NFE_CSTATS.has(c) && rTokens.length > 0) {
          if (!rTokens.some(r => dbIndex.rvs.has(r))) continue;
        }
        return true;
      }
      if (normDesc && dbIndex.codeDescPairs.has(`${c}|${normDesc.slice(0, 60)}`)) return true;
    }
  }
  return false;
}

/* --- Controle do Modal de Upload de Nota Técnica / PDF --- */
function openNtUploadModal() {
  pendingNtFile = null;
  scannedNewCandidates = [];
  document.getElementById('ntUploadForm').reset();
  document.getElementById('savePdfCopyCheck').checked = true;
  document.getElementById('ntFileBadge').style.display = 'none';
  document.getElementById('ntScanReport').style.display = 'none';
  document.getElementById('btnConfirmNtImport').style.display = 'none';
  document.getElementById('btnScanNt').disabled = false;
  document.getElementById('btnScanNt').textContent = '🔍 Vasculhar PDF / Nota Técnica';

  const defaultMod = currentModalidade !== 'TODAS' ? currentModalidade : 'NF-e / NFC-e';
  const radio = document.querySelector(`input[name="ntModalidade"][value="${defaultMod}"]`);
  if (radio) {
    radio.checked = true;
    updateNtModalityHighlight();
  }
  document.getElementById('ntModalBackdrop').classList.add('open');
}

function closeNtUploadModal() {
  document.getElementById('ntModalBackdrop').classList.remove('open');
}

function updateNtModalityHighlight() {
  const selected = document.querySelector('input[name="ntModalidade"]:checked')?.value;
  document.getElementById('modCardNfe')?.classList.toggle('selected-nfe', selected === 'NF-e / NFC-e');
  document.getElementById('modCardNfse')?.classList.toggle('selected-nfse', selected === 'NFS-e Nacional');
  document.getElementById('modCardMdfe')?.classList.toggle('selected-mdfe', selected === 'MDF-e');
  document.getElementById('modCardCte')?.classList.toggle('selected-cte', selected === 'CT-e');
}

function setupNtUploadDropzone() {
  const dropzone = document.getElementById('ntDropzone');
  const fileInput = document.getElementById('ntFileInput');
  if (!dropzone || !fileInput) return;

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handleNtFileSelected(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) handleNtFileSelected(e.target.files[0]);
  });
}

function handleNtFileSelected(file) {
  pendingNtFile = file;
  const badge = document.getElementById('ntFileBadge');
  badge.textContent = `📎 ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  badge.style.display = 'inline-block';

  const lower = file.name.toLowerCase();
  if (lower.includes('mdfe') || lower.includes('mdf-e')) {
    const r = document.querySelector('input[name="ntModalidade"][value="MDF-e"]');
    if (r) { r.checked = true; updateNtModalityHighlight(); }
  } else if (lower.includes('cte') || lower.includes('ct-e') || lower.includes('gtve')) {
    const r = document.querySelector('input[name="ntModalidade"][value="CT-e"]');
    if (r) { r.checked = true; updateNtModalityHighlight(); }
  }

  const ntNameInput = document.getElementById('ntNameInput');
  if (!ntNameInput.value.trim()) {
    if (/moc.*mdfe.*3\.00b/i.test(file.name)) ntNameInput.value = 'MOC MDF-e v3.00b - Anexo I';
    else if (/moc.*cte.*4\.00/i.test(file.name)) ntNameInput.value = 'MOC CT-e v4.00 - Anexo I';
    else {
      const cleanName = file.name.replace(/\(\d+\)/g, '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      const ntMatch = cleanName.match(/NT\s*\d{4}[.\s]\d{3}(?:\s*v\d+[.,]\d+)?/i);
      ntNameInput.value = ntMatch ? ntMatch[0].replace(/\s+/g, ' ') : cleanName;
    }
  }

  document.getElementById('ntScanReport').style.display = 'none';
  document.getElementById('btnConfirmNtImport').style.display = 'none';
}

/* --- Extrator Colunar Especializado para PDFs MOC (MDF-e / CT-e) + NTs Gerais --- */
async function extractStructuredPdfData(file) {
  if (!window.pdfjsLib) {
    throw new Error('Biblioteca PDF.js ainda não carregada. Aguarde um instante ou verifique sua conexão.');
  }
  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const pagesRows = [];
  const flatLines = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const pageHeight = viewport.height;
    const textContent = await page.getTextContent();
    const rowsMap = new Map();

    for (const item of textContent.items) {
      if (!item.str || !item.str.trim()) continue;
      const x = item.transform[4];
      const top = pageHeight - item.transform[5];
      const yKey = Math.round(top / 3.0) * 3.0;
      if (!rowsMap.has(yKey)) rowsMap.set(yKey, []);
      rowsMap.get(yKey).push({ x, top, text: item.str.trim() });
    }

    const sortedY = Array.from(rowsMap.keys()).sort((a, b) => a - b);
    const pageStructuredRows = [];
    for (const y of sortedY) {
      const tokens = rowsMap.get(y).sort((a, b) => a.x - b.x);
      const lineStr = tokens.map(t => t.text).join(' ').replace(/\s+/g, ' ').trim();
      if (lineStr) {
        flatLines.push(lineStr);
        pageStructuredRows.push({ pageNum, y, tokens, lineStr });
      }
    }
    pagesRows.push(pageStructuredRows);
  }
  return { pagesRows, flatLines };
}

function buildTransportSupportTip(rv, codigo, section, descricao, modalidade) {
  const hay = `${section} ${descricao}`.toLowerCase();
  if (hay.includes('não encerrado')) {
    return `Consultar os MDF-e em aberto da placa/CNPJ na SEFAZ (chave e protocolo retornados na rejeição) e transmitir o Evento de Encerramento antes de autorizar novo manifesto.`;
  }
  if (hay.includes('rntrc') || hay.includes('antt') || hay.includes('ciot') || hay.includes('vale pedágio')) {
    return `Conferir a regularidade do RNTRC junto à ANTT, o vínculo da placa ao transportador e o preenchimento correto dos grupos infANTT (CIOT, Vale-Pedágio e infContratante).`;
  }
  if (hay.includes('seguro') || hay.includes('averb')) {
    return `No modal rodoviário para prestador de serviço de transporte (tpEmit=1 ou 3), preencher obrigatoriamente o grupo seg (responsável, CNPJ da seguradora, apólice nApol e averbação nAver).`;
  }
  if (hay.includes('desacordo') || hay.includes('substitui')) {
    return `Para autorizar CT-e de Substituição (tpCTe=3), verificar se o CT-e original está autorizado, dentro do prazo de 60 dias e possui o Evento de Prestação do Serviço em Desacordo registrado pelo tomador.`;
  }
  if (hay.includes('cfop')) {
    return `Revisar o CFOP conforme início e fim da prestação (iniciado em 5 para operação interna, 6 para interestadual, 7 para exterior, ou 5932/6932 quando iniciado em UF diversa do emitente).`;
  }
  if (hay.includes('qr code') || hay.includes('qrcode')) {
    return `Conferir a URL oficial da UF/SVRS no grupo suplementar (qrCodMDFe / qrCodCTe) e a presença/ausência do parâmetro sign conforme o tipo de emissão (Normal vs Contingência).`;
  }
  return `Revisar no emissor o preenchimento dos campos exigidos pela regra ${rv} (cStat ${codigo} — ${section}) do manual de ${modalidade}.`;
}

function parseMocTransportFromPdfRows(pagesRows, modalidade, ntLabel) {
  const rvPattern = modalidade === 'MDF-e'
    ? /^F\d{2,3}[a-z]?$/
    : /^(G\d{3}[a-z]?|H\d{3}[a-z]?|I\d{2,3}[a-z]?|1[0-7]\d)$/;

  const extracted = [];
  let currentRule = null;
  let currentSection = 'Validações Gerais';
  let currentModelPrefix = modalidade === 'MDF-e' ? 'MDF-e (Mod. 58)' : 'CT-e (Mod. 57)';
  let stopAll = false;

  for (const rows of pagesRows) {
    if (stopAll) break;
    for (const row of rows) {
      if (row.y < 60 || row.y > 528) continue;
      const line = row.lineStr;

      if (/^2\.1\s+Regras\s+de\s+Valida/i.test(line) && modalidade === 'CT-e') currentModelPrefix = 'CT-e Carga (Mod. 57)';
      if (/^2\.2\s+Regras\s+de\s+Valida.*67/i.test(line)) {
        if (currentRule) { extracted.push(currentRule); currentRule = null; }
        currentModelPrefix = 'CT-e OS (Mod. 67)';
        currentSection = 'Validações Gerais';
        continue;
      }
      if (/^2\.3\s+Regras\s+de\s+Valida.*64/i.test(line)) {
        if (currentRule) { extracted.push(currentRule); currentRule = null; }
        currentModelPrefix = 'GTV-e (Mod. 64)';
        currentSection = 'Validações Gerais';
        continue;
      }

      if (/^(3|5|6)\s+Leiaute\s+d/i.test(line)) {
        if (currentRule) { extracted.push(currentRule); currentRule = null; }
        stopAll = true;
        break;
      }

      if ((line.includes('Regra de Validação') && (line.includes('cStat') || line.includes('Aplic'))) ||
          /^2(\.\d)?\s+Regras\s+de/i.test(line) ||
          line.startsWith('Grupo Descrição') ||
          line.startsWith('As validações descritas') ||
          line.startsWith('Deverão ser aplicadas') ||
          /^(D|E|E-1|E-2)\s+Validação/.test(line) ||
          line.startsWith('Observação: Podem ser informados até 10 CTe')) {
        continue;
      }

      if (line.startsWith('(*1) Validação possível') || line.startsWith('Não deve ser validado para CTe')) {
        if (currentRule) { extracted.push(currentRule); currentRule = null; }
        continue;
      }

      if (line.includes('Validações ') && row.tokens[0].x > 190 && !/Rejeição:/i.test(line)) {
        currentSection = line.replace(/^#\s*/, '').trim();
        continue;
      }

      const firstTok = row.tokens[0];
      let firstText = firstTok.text;
      if (currentModelPrefix.includes('64') && /^1[0-7]\d$/.test(firstText)) {
        firstText = 'I' + firstText.slice(1);
      }

      if (firstTok.x < 92 && rvPattern.test(firstText) && !(modalidade === 'CT-e' && /^1[0-7]\d$/.test(firstTok.text) && !currentModelPrefix.includes('64'))) {
        if (currentRule) extracted.push(currentRule);
        currentRule = {
          rv: firstText,
          page: row.pageNum,
          modelLabel: currentModelPrefix,
          section: currentSection,
          regraParts: [],
          aplic: '',
          cstat: '',
          msgParts: []
        };
        processMocRowTokens(row.tokens.slice(1), currentRule);
      } else if (currentRule) {
        if (firstTok.x < 85 && /^(Nota\b|Nota\s+\d|IMPORTANTE:|As\s+validações)/i.test(line)) {
          extracted.push(currentRule);
          currentRule = null;
          continue;
        }
        processMocRowTokens(row.tokens, currentRule);
      }
    }
  }
  if (currentRule) extracted.push(currentRule);

  return extracted
    .filter(r => r.cstat || r.msgParts.length > 0)
    .map(r => {
      const codigo = r.cstat || 'S/N';
      let descricao = r.msgParts.join(' ').replace(/\s+/g, ' ').trim();
      if (!descricao) {
        if (codigo === '533') descricao = 'Rejeição: Município do Destinatário inexistente';
        else if (codigo === '614') descricao = 'Rejeição: IE do Substituto Tributário inválida';
        else descricao = `Rejeição cStat ${codigo} (${r.rv})`;
      }
      const regra = r.regraParts.join('\n').trim() || descricao;
      const cleanSec = r.section.replace(/^Validações\s+(da|de|do|dos|das)\s+/i, '').trim();
      const categoria = modalidade === 'CT-e'
        ? `${r.modelLabel.split(' ')[0]}${r.modelLabel.includes('OS') ? ' OS' : ''} — ${cleanSec}`
        : cleanSec;
      const manual = `${ntLabel} - ${r.modelLabel} | Pág. ${r.page} (${r.aplic || 'Obrig.'})`;
      const solucao = buildTransportSupportTip(r.rv, codigo, cleanSec, descricao, modalidade);

      return {
        modalidade,
        codigo,
        rv: r.rv,
        nt: ntLabel,
        categoria,
        descricao,
        regra,
        manual,
        solucao
      };
    });
}

function processMocRowTokens(tokens, ruleObj) {
  const regraLine = [];
  const msgLine = [];

  for (const tok of tokens) {
    const t = tok.text;
    const x = tok.x;

    if (x >= 410 && x < 486 && /^(Obrig[.,]?|Facul[.,]?|Facult[.,]?)$/i.test(t)) {
      ruleObj.aplic = t.replace(/[.,]$/, '');
    } else if (x >= 454 && x < 520 && /^\d{3,4}$/.test(t)) {
      if (!ruleObj.cstat) ruleObj.cstat = t;
    } else if (x >= 488 && x < 556 && /^Rej\.?$/i.test(t)) {
      // Coluna Efeito = Rej.
    } else if (x >= 526) {
      msgLine.push(t);
    } else {
      const embeddedCstat = x >= 445 && x < 520 ? t.match(/(\d{3})/) : null;
      if (embeddedCstat && !ruleObj.cstat) {
        ruleObj.cstat = embeddedCstat[1];
      } else {
        regraLine.push(t);
      }
    }
  }

  if (regraLine.length > 0) ruleObj.regraParts.push(regraLine.join(' '));
  if (msgLine.length > 0) ruleObj.msgParts.push(msgLine.join(' '));
}

/* --- Execução da Varredura no Upload --- */
async function scanUploadedNt() {
  if (!pendingNtFile) {
    alert('Selecione o arquivo PDF (ou Excel/CSV/JSON/TXT) da Nota Técnica para vasculhar.');
    return;
  }

  const modalidade = document.querySelector('input[name="ntModalidade"]:checked')?.value || 'NF-e / NFC-e';
  let ntLabel = document.getElementById('ntNameInput').value.trim();
  const defaultCategoria = document.getElementById('ntDefaultCat').value.trim() ||
    (modalidade === 'NFS-e Nacional' ? 'Regras Gerais DPS/NFS-e' : (modalidade === 'MDF-e' || modalidade === 'CT-e' ? 'Validações Gerais' : 'IBS/CBS'));

  const btnScan = document.getElementById('btnScanNt');
  btnScan.disabled = true;
  btnScan.textContent = '⏳ Vasculhando documento...';

  try {
    const ext = pendingNtFile.name.split('.').pop().toLowerCase();
    let extractedRules = [];

    if (ext === 'pdf') {
      const { pagesRows, flatLines } = await extractStructuredPdfData(pendingNtFile);
      if (!ntLabel) ntLabel = detectNtTitleFromLines(flatLines, pendingNtFile.name);

      if (modalidade === 'MDF-e' || modalidade === 'CT-e') {
        extractedRules = parseMocTransportFromPdfRows(pagesRows, modalidade, ntLabel);
      }
      if (extractedRules.length === 0) {
        extractedRules = parseNtFromTextLines(flatLines, modalidade, ntLabel, defaultCategoria);
      }
    } else if (ext === 'json') {
      const text = await pendingNtFile.text();
      extractedRules = parseNtFromJson(text, modalidade, ntLabel, defaultCategoria);
    } else if (['xlsx', 'xls', 'csv'].includes(ext)) {
      extractedRules = await parseNtFromSpreadsheet(pendingNtFile, modalidade, ntLabel, defaultCategoria);
    } else if (['html', 'htm'].includes(ext)) {
      const htmlText = await pendingNtFile.text();
      extractedRules = parseNtFromHtml(htmlText, modalidade, ntLabel || pendingNtFile.name, defaultCategoria);
    } else {
      const rawText = await pendingNtFile.text();
      const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (!ntLabel) ntLabel = detectNtTitleFromLines(lines, pendingNtFile.name);
      extractedRules = parseNtFromTextLines(lines, modalidade, ntLabel || pendingNtFile.name, defaultCategoria);
    }

    const dbIndex = buildExistingDbIndex(rejections, modalidade);
    const batchIndex = { codes: new Set(), rvs: new Set(), codeRvPairs: new Set(), codeDescPairs: new Set() };

    let alreadyExistingCount = 0;
    const newRules = [];

    for (const rule of extractedRules) {
      rule.modalidade = modalidade;
      if (!rule.nt) rule.nt = ntLabel || pendingNtFile.name.replace(/\.[^.]+$/, '');
      if (!rule.categoria) rule.categoria = inferRuleCategory(rule, modalidade, defaultCategoria);

      if (isRuleAlreadyInDb(rule, dbIndex) || isRuleAlreadyInDb(rule, batchIndex)) {
        alreadyExistingCount++;
      } else {
        newRules.push(rule);
        const cList = expandCodeTokens(rule.codigo);
        const rList = expandRvTokens(rule.rv);
        cList.forEach(c => batchIndex.codes.add(c));
        rList.forEach(r => batchIndex.rvs.add(r));
        cList.forEach(c => rList.forEach(r => batchIndex.codeRvPairs.add(`${c}|${r}`)));
      }
    }

    scannedNewCandidates = newRules;
    renderNtScanReport(extractedRules.length, alreadyExistingCount, newRules);
  } catch (err) {
    console.error('Erro ao vasculhar NT:', err);
    alert('Ocorreu um erro ao analisar o arquivo: ' + (err.message || err));
  } finally {
    btnScan.disabled = false;
    btnScan.textContent = '🔍 Vasculhar PDF / Nota Técnica';
  }
}

function detectNtTitleFromLines(lines, fallbackName) {
  const head = lines.slice(0, 50).join(' ');
  if (/MDFe/i.test(head) && /3\.00b/i.test(head)) return 'MOC MDF-e v3.00b - Anexo I';
  if (/CTe/i.test(head) && /4\.00/i.test(head)) return 'MOC CT-e v4.00 - Anexo I';
  const ntMatch = head.match(/Nota\s+T[eé]cnica\s+(\d{4}\.\d{3})(?:.*?Vers[aã]o\s+(\d+[.,]\d+))?/i);
  if (ntMatch) return `NT ${ntMatch[1]}${ntMatch[2] ? ' v' + ntMatch[2].replace(',', '.') : ''}`;
  return fallbackName.replace(/\.[^.]+$/, '');
}

function inferRuleCategory(rule, modalidade, fallback) {
  const hay = `${rule.rv || ''} ${rule.descricao || ''} ${rule.regra || ''} ${rule.manual || ''}`.toLowerCase();
  if (modalidade === 'MDF-e') {
    if (/rntrc|antt|ciot|vale\s*ped/.test(hay)) return 'ANTT / CIOT / Vale-Pedágio';
    if (/encerrad|placa|rodo|condutor|percurso|seguro/.test(hay)) return 'Modal Rodoviário';
    if (/carregamento\s*posterior/.test(hay)) return 'Carregamento Posterior';
    if (/qrcode|qr\s*code/.test(hay)) return 'QR Code';
    return fallback || 'Validações Gerais MDF-e';
  }
  if (modalidade === 'CT-e') {
    if (/gtve|modelo\s*64|^i\d/i.test(hay)) return 'GTV-e (Mod. 64)';
    if (/cte\s*os|modelo\s*67|bagagem|fretamento|^h\d/i.test(hay)) return 'CT-e OS (Mod. 67)';
    if (/substitui|desacordo/.test(hay)) return 'CT-e de Substituição';
    if (/complementar/.test(hay)) return 'CT-e Complementar';
    if (/globalizado/.test(hay)) return 'CT-e Globalizado';
    if (/subcontrata|redespacho|multimodal|docant/.test(hay)) return 'Redespacho / Subcontratação';
    return fallback || 'CT-e Carga (Mod. 57)';
  }
  if (modalidade === 'NF-e / NFC-e') {
    if (/evento|p12|2p21|1121|2111|110001/.test(hay)) return 'Eventos RTC';
    if (/compra\s*gov|tpentegov|tpopergov|bb0/.test(hay)) return 'Compras Gov';
    if (/monof|comb|anp|pbio|adrem|advalorem/.test(hay)) return 'Monofasia Combustível';
    if (/simples\s*nacional|gtribsn|vibssn|vcbssn/.test(hay)) return 'Simples Nacional';
    if (/sem\s*ie|contribuinte\s*exclusivo|svrs|lcc-rfb|ccc/.test(hay)) return 'Contribuinte sem IE';
    return fallback || 'IBS/CBS';
  }
  if (/certificado|lcr|icp-brasil|utf8|base\s*64|esquema\s*xml/.test(hay)) return 'Recepção / Certificado';
  if (/ibscbs|calculadora|cclasstrib|vcbs|vibs/.test(hay)) return 'IBS / CBS (RTC)';
  return fallback || 'Regras Gerais DPS/NFS-e';
}

function parseNtFromJson(text, modalidade, ntLabel, defaultCat) {
  const parsed = JSON.parse(text);
  const arr = Array.isArray(parsed) ? parsed : (parsed.regras || parsed.rules || parsed.data || []);
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(item => item && (item.codigo || item.cStat || item.codErro || item.rv))
    .map(item => {
      const codigo = String(item.codigo || item.cStat || item.codErro || '').trim();
      const rv = String(item.rv || item.idRegra || '').trim();
      const descricao = String(item.descricao || item.mensagem || '').trim();
      const regra = String(item.regra || item.validacao || descricao).trim();
      const manual = String(item.manual || ntLabel || 'Nota Técnica').trim();
      const categoria = String(item.categoria || '').trim() || inferRuleCategory({ rv, descricao, regra, manual }, modalidade, defaultCat);
      const solucao = String(item.solucao || '').trim() || `Verificar o preenchimento conforme a regra ${rv || codigo} (${descricao}).`;
      return { modalidade, codigo, rv, nt: item.nt || ntLabel, categoria, descricao, regra, manual, solucao };
    });
}

async function parseNtFromSpreadsheet(file, modalidade, ntLabel, defaultCat) {
  if (!window.XLSX) throw new Error('Biblioteca SheetJS (XLSX) não carregada.');
  const buffer = await file.arrayBuffer();
  const workbook = window.XLSX.read(buffer, { type: 'array' });
  const extracted = [];

  for (const sheetName of workbook.SheetNames) {
    const rows = window.XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
    if (rows.length < 2) continue;
    const textLines = rows.map(r => r.filter(Boolean).join(' | ')).filter(Boolean);
    extracted.push(...parseNtFromTextLines(textLines, modalidade, ntLabel || file.name, defaultCat));
  }
  return extracted;
}

function parseNtFromHtml(htmlText, modalidade, ntLabel, defaultCat) {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  const lines = [];
  doc.querySelectorAll('tr').forEach(tr => {
    const cells = Array.from(tr.querySelectorAll('th, td')).map(td => td.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (cells.length > 0) lines.push(cells.join(' | '));
  });
  if (lines.length === 0) {
    lines.push(...(doc.body?.innerText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean));
  }
  return parseNtFromTextLines(lines, modalidade, ntLabel, defaultCat);
}

function parseNtFromTextLines(lines, modalidade, ntLabel, defaultCat) {
  const results = [];
  if (modalidade === 'NFS-e Nacional') {
    const eCodeRegex = /\b(E\d{4})\b/i;
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(eCodeRegex);
      if (!match) continue;
      const codigo = match[1].toUpperCase();
      const windowText = lines.slice(i, Math.min(i + 4, lines.length)).join(' ');
      const rvMatch = windowText.match(/(RN_[A-Z0-9_]+\s*#\d+|#\d+)/i);
      const tagMatch = windowText.match(/((?:NFSe|DPS)\/[A-Za-z0-9_\/]+)/);
      let remainder = lines[i].replace(match[0], '').replace(/^[\s|\-–:]+/, '').trim() || (lines[i + 1] || '');
      if (remainder.length < 6) continue;
      const descricao = remainder.split(/\s*\|\s*/)[0].slice(0, 320);
      const tag = tagMatch ? tagMatch[1] : '';
      results.push({
        modalidade,
        codigo,
        rv: rvMatch ? rvMatch[1] : '',
        nt: ntLabel,
        categoria: '',
        descricao,
        regra: windowText.slice(0, 600),
        manual: `${ntLabel}${tag ? ` | Tag: ${tag}` : ''}`,
        solucao: `Revisar os dados enviados na DPS/NFS-e para corrigir o erro ${codigo}.`
      });
    }
    return results;
  }

  const rvRegex = modalidade === 'MDF-e'
    ? /\b(F\d{2,3}[a-z]?|[0-9]{0,2}[A-Z]{1,3}[0-9]{1,3}[a-z]?(?:\.[0-9]+)?-[0-9]{1,3})\b/
    : (modalidade === 'CT-e'
      ? /\b([GH]\d{3}[a-z]?|I\d{2}|[0-9]{0,2}[A-Z]{1,3}[0-9]{1,3}[a-z]?(?:\.[0-9]+)?-[0-9]{1,3})\b/
      : /\b([0-9]{0,2}[A-Z]{1,3}[0-9]{1,3}[a-z]?(?:\.[0-9]+)?-[0-9]{1,3})\b/);

  const rejInlineRegex = /\b(\d{3,4})\s*[-–:|]?\s*(Rejei[çc][aã]o\s*:\s*.+)/i;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const rvMatch = line.match(rvRegex);
    if (rvMatch) {
      const rv = rvMatch[1];
      const joined = lines.slice(i, Math.min(i + 5, lines.length)).join(' ');
      const m1 = joined.match(/(\d{3,4})\s*(?:Rej\.?\s*)?[|\-–:]?\s*(Rejei[çc][aã]o\s*:\s*[^|]+?)(?:\s+(?:Obrig|Facul)\b|$)/i);
      if (m1) {
        results.push({
          modalidade,
          codigo: m1[1],
          rv,
          nt: ntLabel,
          categoria: '',
          descricao: m1[2].trim().slice(0, 260),
          regra: joined.replace(rv, '').replace(m1[2], '').replace(/\s+/g, ' ').trim().slice(0, 500) || m1[2].trim(),
          manual: `${ntLabel} - RV ${rv}`,
          solucao: `Verificar na emissão de ${modalidade} o atendimento à regra ${rv} (${m1[2].trim().slice(0, 160)}).`
        });
        continue;
      }
    }
    const direct = line.match(rejInlineRegex);
    if (direct) {
      results.push({
        modalidade,
        codigo: direct[1],
        rv: '',
        nt: ntLabel,
        categoria: defaultCat,
        descricao: direct[2].trim().slice(0, 260),
        regra: (lines[i + 1] || direct[2]).slice(0, 500),
        manual: ntLabel,
        solucao: `Revisar os campos relacionados à ${direct[2].trim().slice(0, 160)}.`
      });
    }
  }
  return results;
}

function renderNtScanReport(totalFound, existingCount, newRules) {
  const report = document.getElementById('ntScanReport');
  const btnConfirm = document.getElementById('btnConfirmNtImport');
  report.style.display = 'block';

  document.getElementById('metricTotalFound').textContent = totalFound;
  document.getElementById('metricExisting').textContent = existingCount;
  document.getElementById('metricNew').textContent = newRules.length;

  const listWrap = document.getElementById('ntPreviewList');

  if (totalFound === 0) {
    listWrap.innerHTML = `
      <div style="padding:0.8rem; color:var(--warning-text); background:var(--warning-bg); border-left:4px solid var(--warning-border); border-radius:6px; font-size:0.85rem;">
        Nenhuma regra estruturada foi localizada neste arquivo. Confirme se a modalidade marcada acima (<strong>NF-e</strong>, <strong>NFS-e</strong>, <strong>MDF-e</strong> ou <strong>CT-e</strong>) corresponde ao PDF selecionado.
      </div>
    `;
    btnConfirm.style.display = 'none';
    return;
  }

  if (newRules.length === 0) {
    listWrap.innerHTML = `
      <div style="padding:0.8rem; color:var(--solution-text); background:var(--solution-bg); border-left:4px solid var(--solution-border); border-radius:6px; font-size:0.86rem;">
        <strong>Base já atualizada!</strong> Todas as <strong>${existingCount}</strong> regras encontradas neste PDF/NT já constam na aba correspondente.
      </div>
    `;
    btnConfirm.style.display = 'none';
    return;
  }

  listWrap.innerHTML = newRules.map((item, idx) => {
    const st = getModalityStyle(item.modalidade);
    return `
      <label class="scan-preview-item">
        <input type="checkbox" class="nt-candidate-check" data-idx="${idx}" checked />
        <div>
          <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap; margin-bottom:0.18rem;">
            <span class="code-badge ${st.badge}" style="font-size:0.78rem; padding:0.12rem 0.45rem;">${escapeHtml(item.codigo)}</span>
            ${item.rv ? `<span class="rv-badge" style="font-size:0.73rem;">${escapeHtml(item.rv)}</span>` : ''}
            <span class="tag ${st.tag}" style="font-size:0.7rem;">${escapeHtml(item.categoria)}</span>
          </div>
          <div style="font-weight:600; color:var(--text-strong);">${escapeHtml(item.descricao)}</div>
        </div>
      </label>
    `;
  }).join('');

  btnConfirm.style.display = 'inline-flex';
  btnConfirm.disabled = false;
  btnConfirm.textContent = `✅ Adicionar ${newRules.length} ${newRules.length === 1 ? 'Nova Regra' : 'Novas Regras'} ao Banco`;

  listWrap.querySelectorAll('.nt-candidate-check').forEach(chk => {
    chk.addEventListener('change', () => {
      const count = listWrap.querySelectorAll('.nt-candidate-check:checked').length;
      btnConfirm.disabled = count === 0;
      btnConfirm.textContent = `✅ Adicionar ${count} ${count === 1 ? 'Nova Regra' : 'Novas Regras'} ao Banco`;
    });
  });
}

async function confirmNtImport() {
  const checks = Array.from(document.querySelectorAll('.nt-candidate-check:checked'));
  if (checks.length === 0) return;

  const toAdd = checks.map((chk, i) => {
    const item = scannedNewCandidates[parseInt(chk.dataset.idx, 10)];
    const st = getModalityStyle(item.modalidade);
    return {
      ...item,
      id: `${st.prefix}_nt_${Date.now()}_${i}_${item.codigo.replace(/[^a-zA-Z0-9]/g, '')}_${(item.rv || '').replace(/[^a-zA-Z0-9]/g, '')}`,
      updatedAt: Date.now(),
      localPending: true
    };
  });

  const targetMod = toAdd[0].modalidade;
  const ntLabel = toAdd[0].nt;

  if (pendingNtFile && pendingNtFile.name.toLowerCase().endsWith('.pdf') && document.getElementById('savePdfCopyCheck')?.checked) {
    try {
      await PdfLibraryDB.savePdf(pendingNtFile, targetMod, ntLabel, toAdd.length);
      await refreshSavedPdfsCounter();
    } catch (e) {
      console.warn('Não foi possível salvar cópia do PDF:', e);
    }
  }

  rejections = [...toAdd, ...rejections];
  await persistDatabase(`${toAdd.length} novas regras adicionadas na aba ${targetMod}!`, `Importação de ${toAdd.length} regras de ${ntLabel} (${targetMod})`);

  closeNtUploadModal();

  const tabMap = {
    'NF-e / NFC-e': 'tabNfe',
    'NFS-e Nacional': 'tabNfse',
    'MDF-e': 'tabMdfe',
    'CT-e': 'tabCte'
  };
  const targetTab = document.getElementById(tabMap[targetMod]);
  if (targetTab) {
    setModalidade(targetMod, targetTab);
  } else {
    rebuildFilterChips();
    renderCards();
  }
}
