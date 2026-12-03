// Connexion à une IA choisie par l'utilisateur (clé personnelle) pour créer des fiches et des cartes.
// La clé reste sur l'appareil : elle n'est jamais envoyée à Firebase, seulement au fournisseur choisi.

export const PROVIDERS = {
  anthropic: { label: 'Claude (Anthropic)', model: 'claude-haiku-4-5-20251001', base: 'https://api.anthropic.com' },
  openai: { label: 'ChatGPT (OpenAI)', model: 'gpt-4o-mini', base: 'https://api.openai.com/v1' },
  gemini: { label: 'Gemini (Google)', model: 'gemini-2.5-flash', base: 'https://generativelanguage.googleapis.com/v1beta' },
  compatible: { label: 'Autre IA (compatible OpenAI)', model: '', base: '' },
};

// ---------- configuration (clé gardée sur l'appareil, ou seulement le temps de la page) ----------
const STORE = 'revise.ai';
let memory = null;

export function loadConfig() {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(STORE);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveConfig(cfg, remember) {
  memory = cfg;
  try {
    if (remember) localStorage.setItem(STORE, JSON.stringify(cfg));
    else localStorage.removeItem(STORE);
  } catch {
    /* stockage indisponible : la clé reste en mémoire jusqu'à la fermeture de la page */
  }
}

export function clearConfig() {
  memory = null;
  try {
    localStorage.removeItem(STORE);
  } catch {
    /* rien à effacer */
  }
}

export const isRemembered = () => {
  try {
    return localStorage.getItem(STORE) !== null;
  } catch {
    return false;
  }
};

// ---------- le prompt ----------
export function buildPrompt({ classe, matiere, cours, text, wantFiche, nCartes, hasImages }) {
  const sortie = [];
  if (wantFiche) sortie.push('"fiche" : une fiche de révision (voir format ci-dessous)');
  else sortie.push('"fiche" : "" (chaîne vide, aucune fiche demandée)');
  sortie.push(nCartes > 0 ? `"cartes" : exactement ${nCartes} cartes question/réponse` : '"cartes" : [] (aucune carte demandée)');

  const system = [
    "Tu es un professeur expert qui aide un élève à réviser.",
    "À partir du cours fourni, produis un contenu de révision fiable, clair et fidèle au cours.",
    "N'invente rien : si une information n'est pas dans le cours et que tu n'en es pas sûr, ne l'ajoute pas.",
    `Écris en français, à la portée d'un élève de ${classe}. Matière : ${matiere}. Cours : ${cours}.`,
    "",
    "Réponds UNIQUEMENT par un objet JSON valide, sans texte avant ni après, avec ces clés :",
    '{"titre": "titre court de la fiche", "fiche": "…", "cartes": [{"question": "…", "reponse": "…"}]}',
    ...sortie.map((s) => `- ${s}`),
    "",
    'Format de "fiche" : texte simple, une ligne par élément. "# Titre", "## Sous-titre", puces "- ", mots importants entre **doubles étoiles**.',
    "Fiche concise (une à deux pages) : définitions, formules, méthodes, exemples. Utilise \\n pour les retours à la ligne dans le JSON.",
    'Cartes : question courte (200 caractères max) et réponse courte (300 caractères max), qui testent l\'essentiel du cours.',
  ].join('\n');

  const user = [
    `Voici mon cours (${classe} › ${matiere} › ${cours}).`,
    hasImages ? 'Des photos de mon cours sont jointes : lis-les attentivement.' : '',
    text ? `\n--- DÉBUT DU COURS ---\n${text}\n--- FIN DU COURS ---` : '',
  ].filter(Boolean).join('\n');

  return { system, user };
}

// ---------- lecture de la réponse ----------
// Accepte du JSON propre, du JSON entouré de texte ou de ```, ou simplement un texte (alors c'est la fiche).
export function parseAnswer(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error("La réponse de l'IA est vide.");
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const j = JSON.parse(text.slice(start, end + 1));
      const cartes = (Array.isArray(j.cartes) ? j.cartes : [])
        .map((c) => ({ question: String(c?.question ?? '').trim(), reponse: String(c?.reponse ?? c?.answer ?? '').trim() }))
        .filter((c) => c.question && c.reponse);
      const fiche = typeof j.fiche === 'string' ? j.fiche.trim() : '';
      if (fiche || cartes.length) return { titre: String(j.titre ?? '').trim(), fiche, cartes };
    } catch {
      /* pas du JSON : on retombe sur le texte brut */
    }
  }
  return { titre: '', fiche: text.replace(/^```[a-z]*\s*|\s*```$/gi, '').trim(), cartes: [] };
}

// ---------- appels aux fournisseurs ----------
const trim = (s) => String(s || '').trim().replace(/\/+$/, '');

async function post(url, headers, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error("L'IA met trop de temps à répondre. Réessaie.");
    throw new Error("Impossible de joindre l'IA. Vérifie ta connexion, ou que ce fournisseur accepte les appels depuis un navigateur.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      detail = String(j?.error?.message ?? j?.error ?? j?.message ?? '').slice(0, 200);
    } catch {
      /* corps illisible */
    }
    if (res.status === 401 || res.status === 403) throw new Error("L'IA refuse ta clé. Vérifie-la dans « Mon compte → Connexion IA ».");
    if (res.status === 404) throw new Error(`Modèle ou adresse introuvable chez le fournisseur. ${detail}`.trim());
    if (res.status === 429) throw new Error("Trop de demandes ou quota atteint chez le fournisseur. Réessaie plus tard.");
    throw new Error(`Erreur de l'IA (${res.status}). ${detail}`.trim());
  }
  try {
    return await res.json();
  } catch {
    throw new Error("Réponse inattendue de l'IA.");
  }
}

// images : tableau de chaînes base64 (JPEG). Renvoie le texte de la réponse.
export async function callAI(cfg, { system, user, images = [] }) {
  const p = PROVIDERS[cfg.provider];
  if (!p) throw new Error('Choisis une IA dans « Connexion IA ».');
  const model = cfg.model || p.model;
  const base = trim(cfg.base) || p.base;
  if (!cfg.key) throw new Error('Ajoute ta clé dans « Connexion IA ».');
  if (!model) throw new Error('Indique le nom du modèle dans « Connexion IA ».');
  if (!base) throw new Error("Indique l'adresse de l'IA dans « Connexion IA ».");

  if (cfg.provider === 'anthropic') {
    const j = await post(`${base}/v1/messages`, {
      'x-api-key': cfg.key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    }, {
      model,
      max_tokens: 4096,
      system,
      messages: [{ role: 'user', content: [
        ...images.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })),
        { type: 'text', text: user },
      ] }],
    });
    return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }

  if (cfg.provider === 'gemini') {
    const j = await post(`${base}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': cfg.key }, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [
        ...images.map((data) => ({ inlineData: { mimeType: 'image/jpeg', data } })),
        { text: user },
      ] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 4096 },
    });
    return (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
  }

  // OpenAI et IA compatibles OpenAI
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: [
        ...images.map((data) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data}` } })),
        { type: 'text', text: user },
      ] },
    ],
  };
  if (cfg.provider === 'openai') body.response_format = { type: 'json_object' };
  const j = await post(`${base}/chat/completions`, { Authorization: `Bearer ${cfg.key}` }, body);
  return j.choices?.[0]?.message?.content ?? '';
}
