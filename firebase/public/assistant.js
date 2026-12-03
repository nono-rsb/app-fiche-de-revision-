// « Créer avec l'IA » : connexion à une IA (clé personnelle) ou copier / coller, relecture, puis enregistrement
// en fiche (PDF) et / ou en cartes de révision.
import { db } from './firebase.js';
import { collection, doc, writeBatch } from './vendor/firebase.js';
import { $, el, toast, clean, errMsg, requireOnline } from './util.js';
import { state } from './state.js';
import { PROVIDERS, loadConfig, saveConfig, clearConfig, isRemembered, buildPrompt, parseAnswer, callAI } from './ai.js';
import { photoForAI, MAX_FILE_SIZE } from './files.js';
import { renderFiche } from './render.js';
import { addPreparedFiche } from './library.js';
import { loadCards } from './review.js';

const aiDialog = $('aiDialog');
const connDialog = $('aiConnDialog');
const MAX_PHOTOS = 4;
let photos = []; // [{ file, url }]
let pane = 'direct';

// ---------- état de la connexion ----------
const describe = (cfg) => `${PROVIDERS[cfg.provider]?.label ?? cfg.provider} · modèle ${cfg.model || PROVIDERS[cfg.provider]?.model || '?'}`;
function refreshStatus() {
  const cfg = loadConfig();
  $('aiStatus').textContent = cfg?.key ? `Connectée : ${describe(cfg)}.` : "Pas encore connectée : ajoute ta clé avec « Connexion IA… », ou passe en « Copier / coller ».";
  $('accAI').textContent = cfg?.key ? describe(cfg) : 'Pas connectée';
}
$('accountBtn').addEventListener('click', refreshStatus);

// ---------- fenêtre principale ----------
function setPane(p) {
  pane = p;
  $('paneDirect').hidden = p !== 'direct';
  $('panePaste').hidden = p !== 'paste';
  document.querySelectorAll('#aiTabs button').forEach((b) => b.classList.toggle('on', b.dataset.pane === p));
}
document.querySelectorAll('#aiTabs button').forEach((b) => { b.onclick = () => setPane(b.dataset.pane); });

function renderPhotos() {
  $('aPhotoList').replaceChildren(
    ...photos.map((p, i) => {
      const rm = el('button', { type: 'button', className: 'small icon danger', textContent: '✕', title: 'Retirer' });
      rm.onclick = () => { URL.revokeObjectURL(p.url); photos.splice(i, 1); renderPhotos(); };
      return el('div', { className: 'pageRow' }, el('img', { className: 'thumb', src: p.url, alt: '' }), el('span', { className: 'pname', textContent: p.file.name }), rm);
    })
  );
  $('aDropTitle').textContent = photos.length ? '＋ Ajouter une autre photo' : '📷 Ajouter des photos du cours';
}
$('aPhotos').onchange = () => {
  for (const file of $('aPhotos').files) {
    if (photos.length >= MAX_PHOTOS) { toast(`${MAX_PHOTOS} photos au maximum`); break; }
    photos.push({ file, url: URL.createObjectURL(file) });
  }
  $('aPhotos').value = '';
  renderPhotos();
};

function showForm() {
  $('aiForm').hidden = false;
  $('aiResult').hidden = true;
  $('aiBack').hidden = true;
}

function openAI({ cards = false } = {}) {
  $('aiError').textContent = '';
  $('aiError2').textContent = '';
  $('aWantFiche').checked = !cards;
  $('aWantCards').checked = true;
  showForm();
  refreshStatus();
  setPane(loadConfig()?.key ? 'direct' : 'paste');
  aiDialog.showModal();
}
$('aiBtn').onclick = () => openAI();
$('aiBtn2').onclick = () => openAI({ cards: true });
$('aiClose').onclick = () => aiDialog.close();
aiDialog.addEventListener('close', () => {
  photos.forEach((p) => URL.revokeObjectURL(p.url));
  photos = [];
  renderPhotos();
});
$('aiBack').onclick = showForm;

function readInputs() {
  const inp = {
    classe: clean($('aClasse').value), matiere: clean($('aMatiere').value), cours: clean($('aCours').value),
    text: $('aText').value.trim(),
    wantFiche: $('aWantFiche').checked,
    nCartes: $('aWantCards').checked ? Number($('aNCards').value) : 0,
  };
  const err = (m) => { $('aiError').textContent = m; return null; };
  $('aiError').textContent = '';
  if (!inp.classe || !inp.matiere || !inp.cours) return err('Classe, matière et cours sont obligatoires.');
  if (!inp.wantFiche && !inp.nCartes) return err('Coche « fiche » ou « cartes ».');
  return inp;
}

// ---------- génération directe, avec la clé de l'utilisateur ----------
$('aiConnOpen').onclick = () => openConn();
$('aiGo').onclick = async () => {
  const inp = readInputs();
  if (!inp) return;
  const cfg = loadConfig();
  if (!cfg?.key) return ($('aiError').textContent = "Connecte d'abord ton IA avec « Connexion IA… ».");
  if (!inp.text && !photos.length) return ($('aiError').textContent = 'Colle le texte de ton cours ou ajoute des photos.');
  $('aiGo').disabled = true;
  $('aiGo').textContent = 'Génération…';
  try {
    await requireOnline();
    const images = await Promise.all(photos.map((p) => photoForAI(p.file)));
    const { system, user } = buildPrompt({ ...inp, hasImages: images.length > 0 });
    showResult(parseAnswer(await callAI(cfg, { system, user, images })), inp);
  } catch (e) {
    $('aiError').textContent = errMsg(e);
  } finally {
    $('aiGo').disabled = false;
    $('aiGo').textContent = '✨ Générer';
  }
};

// ---------- copier / coller, avec n'importe quelle IA ----------
$('aiCopy').onclick = async () => {
  const inp = readInputs();
  if (!inp) return;
  const { system, user } = buildPrompt({ ...inp, hasImages: false });
  const extra = !inp.text ? "\n(Je joins les photos de mon cours à cette conversation.)" : '';
  const full = `${system}\n\n${user}${extra}`;
  try {
    await navigator.clipboard.writeText(full);
    toast('Prompt copié ✔ Colle-le dans ton IA');
  } catch {
    $('aPrompt').hidden = false;
    $('aPrompt').value = full;
    $('aPrompt').select();
    toast('Copie le texte affiché (Ctrl+C), puis colle-le dans ton IA');
  }
};
$('aiUse').onclick = () => {
  const inp = readInputs();
  if (!inp) return;
  try {
    showResult(parseAnswer($('aPasted').value), inp);
  } catch (e) {
    $('aiError').textContent = errMsg(e);
  }
};

// ---------- relecture ----------
function autosize(t) {
  t.style.height = 'auto';
  t.style.height = `${t.scrollHeight + 2}px`;
}
$('aCards').addEventListener('input', (e) => { if (e.target.tagName === 'TEXTAREA') autosize(e.target); });
let current = null; // { inp }
function showResult(r, inp) {
  if (!r.fiche && !r.cartes.length) throw new Error("L'IA n'a rien renvoyé d'utilisable. Réessaie.");
  current = { inp };
  $('aTitle').value = r.titre || inp.cours;
  $('aFiche').value = r.fiche;
  $('aFicheBox').hidden = !r.fiche;
  $('aiSaveFiche').disabled = false;
  $('aiSaveFiche').textContent = 'Enregistrer la fiche (PDF)';
  $('aCardsBox').hidden = !r.cartes.length;
  $('aiSaveCards').disabled = false;
  $('aiSaveCards').textContent = 'Enregistrer les cartes cochées';
  $('aCardsCount').textContent = `(${r.cartes.length})`;
  $('aCards').replaceChildren(
    ...r.cartes.map((c) =>
      el('div', { className: 'aiCard' },
        el('input', { type: 'checkbox', checked: true, ariaLabel: 'Garder cette carte' }),
        el('div', { className: 'fields' },
          el('textarea', { rows: 2, value: c.question.slice(0, 500), maxLength: 500, ariaLabel: 'Question' }),
          el('textarea', { rows: 2, value: c.reponse.slice(0, 1000), maxLength: 1000, ariaLabel: 'Réponse' })))
    )
  );
  $('aiError').textContent = '';
  $('aiError2').textContent = '';
  $('aiForm').hidden = true;
  $('aiResult').hidden = false;
  $('aiBack').hidden = false;
  requestAnimationFrame(() => document.querySelectorAll('#aCards textarea').forEach(autosize));
}

$('aiSaveFiche').onclick = async () => {
  const { inp } = current;
  const title = clean($('aTitle').value, 150) || inp.cours;
  const text = $('aFiche').value.trim();
  $('aiError2').textContent = '';
  if (!text) return ($('aiError2').textContent = 'La fiche est vide.');
  $('aiSaveFiche').disabled = true;
  $('aiSaveFiche').textContent = 'Mise en page…';
  try {
    await requireOnline();
    const out = await renderFiche({ title, subtitle: `${inp.classe} › ${inp.matiere} › ${inp.cours}`, text });
    if (out.bytes.length > MAX_FILE_SIZE) throw new Error('Fiche trop longue pour être enregistrée (5 Mo max). Raccourcis-la.');
    addPreparedFiche({ bytes: out.bytes, mime: 'application/pdf', thumb: out.thumb, name: `${title}.pdf` }, { title, classe: inp.classe, matiere: inp.matiere, cours: inp.cours });
    $('aiSaveFiche').textContent = '✔ Fiche enregistrée';
    toast('Fiche créée ✔');
  } catch (e) {
    $('aiError2').textContent = errMsg(e);
    $('aiSaveFiche').disabled = false;
    $('aiSaveFiche').textContent = 'Enregistrer la fiche (PDF)';
  }
};

$('aiSaveCards').onclick = async () => {
  const { inp } = current;
  const items = [...document.querySelectorAll('#aCards .aiCard')]
    .filter((r) => r.querySelector('input[type=checkbox]').checked)
    .map((r) => {
      const [q, a] = r.querySelectorAll('textarea');
      return { question: clean(q.value, 500), answer: clean(a.value, 1000) };
    })
    .filter((c) => c.question && c.answer);
  $('aiError2').textContent = '';
  if (!items.length) return ($('aiError2').textContent = 'Coche au moins une carte, avec sa question et sa réponse.');
  $('aiSaveCards').disabled = true;
  $('aiSaveCards').textContent = 'Enregistrement…';
  try {
    await requireOnline();
    const batch = writeBatch(db);
    const now = Date.now();
    items.forEach((c, i) => {
      batch.set(doc(collection(db, 'cards')), {
        ownerId: state.user.uid, classe: inp.classe, matiere: inp.matiere, cours: inp.cours,
        question: c.question, answer: c.answer, box: 1, due: now, reviews: 0, createdAt: now + i,
      });
    });
    await batch.commit();
    await loadCards();
    $('aiSaveCards').textContent = `✔ ${items.length} carte${items.length > 1 ? 's' : ''} enregistrée${items.length > 1 ? 's' : ''}`;
    toast('Cartes créées ✔');
  } catch (e) {
    $('aiError2').textContent = errMsg(e);
    $('aiSaveCards').disabled = false;
    $('aiSaveCards').textContent = 'Enregistrer les cartes cochées';
  }
};

// ---------- fenêtre « Connexion IA » ----------
const HELP = {
  gemini: "Clé gratuite : aistudio.google.com → « Get API key ».",
  anthropic: 'Clé : console.anthropic.com (compte avec crédit ; une fiche coûte quelques centimes au plus).',
  openai: 'Clé : platform.openai.com (compte avec crédit ; une fiche coûte quelques centimes au plus).',
  compatible: "Indique l'adresse de l'IA (ex. https://api.groq.com/openai/v1), son modèle et ta clé.",
};
function updateProviderUI() {
  const p = $('cProvider').value;
  $('cModel').placeholder = PROVIDERS[p].model || 'ex : llama-3.3-70b-versatile';
  $('cBase').placeholder = PROVIDERS[p].base || 'https://…';
  $('cHelp').textContent = HELP[p];
}
$('cProvider').onchange = updateProviderUI;

function openConn() {
  const cfg = loadConfig();
  $('cProvider').value = cfg?.provider || 'gemini';
  $('cKey').value = cfg?.key || '';
  $('cModel').value = cfg?.model || '';
  $('cBase').value = cfg?.base || '';
  $('cRemember').checked = cfg ? isRemembered() : true;
  $('cError').textContent = '';
  $('cInfo').textContent = '';
  updateProviderUI();
  connDialog.showModal();
}
const formConfig = () => ({ provider: $('cProvider').value, key: $('cKey').value.trim(), model: $('cModel').value.trim(), base: $('cBase').value.trim() });

$('aiConnBtn').onclick = () => { $('accountDialog').close(); openConn(); };
$('cClose').onclick = () => connDialog.close();
$('cTest').onclick = async () => {
  const cfg = formConfig();
  $('cError').textContent = '';
  $('cInfo').textContent = '';
  if (!cfg.key) return ($('cError').textContent = 'Colle ta clé avant de tester.');
  $('cTest').disabled = true;
  try {
    await requireOnline();
    await callAI(cfg, { system: 'Réponds uniquement par le mot OK.', user: 'Test de connexion.' });
    $('cInfo').textContent = 'Connexion réussie ✔';
  } catch (e) {
    $('cError').textContent = errMsg(e);
  } finally {
    $('cTest').disabled = false;
  }
};
$('cSave').onclick = () => {
  const cfg = formConfig();
  if (!cfg.key) return ($('cError').textContent = 'Colle ta clé.');
  saveConfig(cfg, $('cRemember').checked);
  refreshStatus();
  connDialog.close();
  toast('Connexion enregistrée ✔');
};
$('cClear').onclick = () => {
  clearConfig();
  $('cKey').value = '';
  $('cInfo').textContent = 'Clé effacée de cet appareil.';
  $('cError').textContent = '';
  refreshStatus();
};
refreshStatus();
