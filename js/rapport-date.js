/**
 * FTS — Changer la date d'un rapport journalier (Supervision › Détail chantier)
 * ==========================================================================
 * Cas d'usage : un chef envoie son rapport à la mauvaise date (ex : le rapport
 * du jeudi 26/11 enregistré le mardi 01/12). Tout est gardé, seule la date
 * change :
 *   1. Suivi du chantier (Sheets) : la date des lignes de CE rapport (cet
 *      atelier) est changée dans tous les onglets (FTSSheets.changerDateRapport).
 *   2. PDF du dossier RAPPORT JOURNALIER : renommé ET corrigé (la date imprimée
 *      en en-tête, en haut des pages suivantes et en pied de page est remplacée),
 *      avec une mention « Date corrigée le … par … » en bas de la 1re page.
 *      Le fichier garde le même identifiant Drive (même original pour le robot).
 *   3. Copie de RAPPORTS PAR CHEF : l'ancienne copie (mauvais mois) est mise à
 *      la corbeille ; le robot de recopie range la version corrigée dans le bon
 *      mois à son prochain passage (toutes les heures).
 *
 * Les observations générales et la signature ne sont stockées que dans le PDF :
 * c'est pour ça qu'on corrige le PDF existant au lieu de le regénérer.
 */
const FTSRapportDate = (() => {
  const JOURS = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
  const API = "https://www.googleapis.com/drive/v3";
  const UPLOAD = "https://www.googleapis.com/upload/drive/v3";

  const isoVersFR = (iso) => { const [a, m, j] = iso.split("-"); return `${j}/${m}/${a}`; };
  const frVersISO = (fr) => { const [j, m, a] = fr.split("/"); return `${a}-${m}-${j}`; };
  const jourDe = (iso) => JOURS[new Date(iso + "T12:00:00").getDay()];
  const echapRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // ─── Correction du PDF (fonction pure, testable hors navigateur) ──────
  /**
   * Remplace la date imprimée dans un PDF de rapport journalier.
   * Ne touche qu'aux 3 emplacements dessinés par l'appli :
   *   - en-tête page 1 : « Mardi 01/12/2026 »
   *   - en-tête des pages suivantes : « 01/12/2026 - suite »
   *   - pied de page : « 25FTS825 - 01/12/2026 - page 1/2 »
   * (une date tapée dans les observations n'est pas modifiée).
   *
   * @returns {Promise<{bytes:Uint8Array, remplacements:number}>}
   */
  async function corrigerPdfAvec(PDFLib, pdfjsLib, bytes, ancienneISO, nouvelleISO, mention) {
    const vieux = isoVersFR(ancienneISO), neuf = isoVersFR(nouvelleISO);
    const reJour = new RegExp(`^(${JOURS.join("|")})\\s+${echapRegex(vieux)}$`, "i");
    const reSuite = new RegExp(`^${echapRegex(vieux)} - suite$`);
    const rePied = new RegExp(`^(.*) - ${echapRegex(vieux)} - page (\\d+)/(\\d+)$`);

    // 1. Repérer les textes et leur position (pdf.js lit le PDF tel quel)
    const lecture = await pdfjsLib.getDocument({ data: bytes.slice(0), isEvalSupported: false }).promise;
    const cibles = [];
    for (let p = 1; p <= lecture.numPages; p++) {
      const page = await lecture.getPage(p);
      const contenu = await page.getTextContent();
      contenu.items.forEach((it) => {
        const s = String(it.str || "").trim();
        let texte = null, type = null;
        if (reJour.test(s)) { texte = `${jourDe(nouvelleISO)} ${neuf}`; type = "entete"; }
        else if (reSuite.test(s)) { texte = `${neuf} - suite`; type = "suite"; }
        else if (rePied.test(s)) { const m = s.match(rePied); texte = `${m[1]} - ${neuf} - page ${m[2]}/${m[3]}`; type = "pied"; }
        if (!texte) return;
        const t = it.transform;
        cibles.push({ page: p - 1, type, texte, x: t[4], y: t[5], taille: Math.hypot(t[0], t[1]) || Math.abs(t[3]), largeur: it.width });
      });
    }
    await lecture.destroy();
    if (!cibles.length) return { bytes: null, remplacements: 0 };

    // 2. Masquer l'ancienne date et écrire la nouvelle au même endroit
    const doc = await PDFLib.PDFDocument.load(bytes);
    const normal = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    const gras = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    const rgb = (r, g, b) => PDFLib.rgb(r / 255, g / 255, b / 255);
    const STYLE = {
      entete: { police: normal, couleur: rgb(40, 40, 40), droite: false },
      suite: { police: gras, couleur: rgb(58, 58, 58), droite: true },
      pied: { police: normal, couleur: rgb(150, 150, 150), droite: true },
    };
    const pages = doc.getPages();
    let piedPage1 = null;
    cibles.forEach((c) => {
      const page = pages[c.page];
      const st = STYLE[c.type];
      page.drawRectangle({ x: c.x - 0.8, y: c.y - c.taille * 0.28, width: c.largeur + 1.6, height: c.taille * 1.18, color: PDFLib.rgb(1, 1, 1) });
      const l = st.police.widthOfTextAtSize(c.texte, c.taille);
      const x = st.droite ? c.x + c.largeur - l : c.x;
      page.drawText(c.texte, { x, y: c.y, size: c.taille, font: st.police, color: st.couleur });
      if (c.type === "pied" && c.page === 0) piedPage1 = c;
    });

    // 3. Trace de la correction (bas de la 1re page, à gauche du pied de page)
    if (mention) {
      const p1 = pages[0];
      const y = piedPage1 ? piedPage1.y : 14;
      p1.drawText(mention, { x: 8 * 72 / 25.4, y, size: 6.5, font: normal, color: rgb(150, 150, 150) });
    }
    return { bytes: await doc.save(), remplacements: cibles.length };
  }

  // ─── Chargement des bibliothèques (navigateur) ─────────────────────────
  const scripts = {};
  function charger(src, globale) {
    if (window[globale]) return Promise.resolve(window[globale]);
    if (!scripts[src]) {
      scripts[src] = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = () => resolve(window[globale]);
        s.onerror = () => { delete scripts[src]; reject(new Error(`Impossible de charger ${src} (réseau ?)`)); };
        document.head.appendChild(s);
      });
    }
    return scripts[src];
  }
  async function bibliotheques() {
    const [PDFLib, pdfjsLib] = await Promise.all([charger("/lib/pdflib/pdf-lib.min.js", "PDFLib"), charger("/lib/pdfjs/pdf.min.js", "pdfjsLib")]);
    pdfjsLib.GlobalWorkerOptions.workerSrc = "/lib/pdfjs/pdf.worker.min.js";
    return { PDFLib, pdfjsLib };
  }

  // ─── Drive ─────────────────────────────────────────────────────────────
  const auth = () => ({ Authorization: "Bearer " + FTSAuth.getToken() });
  const q = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");

  async function telecharger(id) {
    const r = await fetch(`${API}/files/${id}?alt=media`, { headers: auth() });
    if (!r.ok) throw new Error(`Téléchargement du PDF impossible (${r.status})`);
    return new Uint8Array(await r.arrayBuffer());
  }
  /** Remplace le contenu ET le nom d'un fichier (même identifiant Drive, description gardée) */
  async function remplacerFichier(id, nom, bytes) {
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify({ name: nom })], { type: "application/json" }));
    if (bytes) form.append("file", new Blob([bytes], { type: "application/pdf" }));
    const url = bytes ? `${UPLOAD}/files/${id}?uploadType=multipart&fields=id,name` : `${API}/files/${id}?fields=id,name`;
    const r = bytes
      ? await fetch(url, { method: "PATCH", headers: auth(), body: form })
      : await fetch(url, { method: "PATCH", headers: { ...auth(), "Content-Type": "application/json" }, body: JSON.stringify({ name: nom }) });
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      throw new Error(`Mise à jour du PDF refusée : ${(e.error && e.error.message) || r.status}`);
    }
  }
  /** Copies rangées par le robot (description « FTS-SRC:{id}:… ») → corbeille. Renvoie le nb mis à la corbeille / refusés. */
  async function retirerCopiesRobot(nom, idSource) {
    const r = await fetch(`${API}/files?q=${encodeURIComponent(`name = '${q(nom)}' and trashed = false`)}&fields=files(id,description)&spaces=drive`, { headers: auth() });
    if (!r.ok) return { retirees: 0, refusees: 0 };
    const copies = ((await r.json()).files || []).filter((f) => String(f.description || "").startsWith(`FTS-SRC:${idSource}:`));
    let retirees = 0, refusees = 0;
    for (const f of copies) {
      const t = await fetch(`${API}/files/${f.id}`, { method: "PATCH", headers: { ...auth(), "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
      if (t.ok) retirees++; else refusees++;
    }
    return { retirees, refusees };
  }
  async function trouverPdf(code, dossierId, ancienneISO, atelier) {
    const noms = [...new Set([FTSSheets.nomFichierRapport(ancienneISO, code, atelier || ""), `${ancienneISO}_Rapport journalier_${code}.pdf`, FTSSheets.nomFichierRapport(ancienneISO, code, atelier || "", "PIEUX")])];
    for (const n of noms) { const f = await FTSDrive.findFilesExact(n, dossierId); if (f.length) return f[0]; }
    return null;
  }

  // ─── Opération complète ────────────────────────────────────────────────
  /**
   * @param {Object} o
   * @param {string} o.chantierId, o.chantierName, o.code
   * @param {string} o.ancienne  JJ/MM/AAAA
   * @param {string} o.nouvelle  JJ/MM/AAAA
   * @param {string} o.atelier   atelier du rapport (colonne Atelier de Production)
   * @param {string} [o.idClasseur] id du classeur de suivi affiché
   * @param {function} [o.etape] callback(texte) pour afficher l'avancement
   * @returns {Promise<{lignes:number, pdf:string, copies:{retirees:number, refusees:number}}>}
   */
  async function changerDate({ chantierId, chantierName, code, ancienne, nouvelle, atelier, idClasseur, etape }) {
    const dire = etape || (() => {});
    const ancISO = frVersISO(ancienne), nouvISO = frVersISO(nouvelle);

    // Vérifications AVANT toute modification
    dire("Vérification…");
    const { id: dossierId } = await FTSDrive.getDossierModuleChantier(code, "RAPPORT JOURNALIER");
    const pdf = await trouverPdf(code, dossierId, ancISO, atelier);
    const nouveauNom = pdf ? pdf.name.replace(ancISO + "_", nouvISO + "_") : null;
    if (nouveauNom && (await FTSDrive.findFilesExact(nouveauNom, dossierId)).length) {
      throw new Error(`Un PDF « ${nouveauNom} » existe déjà : un rapport de cet atelier est déjà enregistré le ${nouvelle}.`);
    }

    // 1. Suivi du chantier (contrôle aussi qu'aucun rapport n'existe déjà à la nouvelle date)
    dire("Suivi du chantier…");
    const lignes = await FTSSheets.changerDateRapport(chantierId, chantierName, ancienne, nouvelle, atelier || "", idClasseur || null);

    // 2. PDF : corrigé + renommé (même fichier)
    let etatPdf = "absent";
    if (pdf) {
      dire("PDF…");
      try {
        let qui = "";
        try { const u = await FTSAuth.getUserInfo(); qui = (u && (u.email || u.name)) || ""; } catch (e) {}
        const auj = new Date();
        const mention = `Date corrigée le ${String(auj.getDate()).padStart(2, "0")}/${String(auj.getMonth() + 1).padStart(2, "0")}/${auj.getFullYear()}${qui ? " par " + qui : ""} (saisi à l'origine au ${ancienne})`;
        const { PDFLib, pdfjsLib } = await bibliotheques();
        const r = await corrigerPdfAvec(PDFLib, pdfjsLib, await telecharger(pdf.id), ancISO, nouvISO, mention);
        await remplacerFichier(pdf.id, nouveauNom, r.bytes);
        etatPdf = r.bytes ? "corrige" : "renomme";
      } catch (e) {
        console.warn("Correction du PDF impossible, simple renommage :", e);
        await remplacerFichier(pdf.id, nouveauNom, null);
        etatPdf = "renomme";
      }
    }

    // 3. Ancienne copie de RAPPORTS PAR CHEF (le robot recopie la bonne version)
    let copies = { retirees: 0, refusees: 0 };
    if (pdf) {
      dire("Copie du chef…");
      try { copies = await retirerCopiesRobot(pdf.name, pdf.id); } catch (e) { console.warn(e); }
    }
    return { lignes, pdf: etatPdf, copies };
  }

  return { changerDate, corrigerPdfAvec, isoVersFR, frVersISO, jourDe };
})();

if (typeof window !== "undefined") window.FTSRapportDate = FTSRapportDate;
if (typeof module !== "undefined") module.exports = FTSRapportDate;
