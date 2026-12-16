/**
 * visionneuse-pdf.js — affiche un PDF du Drive dans une fenêtre au-dessus de la page
 * (au lieu d'un nouvel onglet Drive).
 *
 * FTSVisionneusePdf.ouvrir(liste, index)
 *   liste : [{ id, nom, titre?, sous?, lien? }] — fichiers Drive
 *   index : document affiché en premier
 *
 * - Le PDF est lu avec la connexion de la Supervision (FTSAuth.getToken) :
 *   pas besoin d'être connecté à Google dans le navigateur.
 * - Lecteur PDF du navigateur : zoom, impression, téléchargement.
 * - ◀ ▶ ou flèches du clavier : document précédent / suivant de la liste.
 * - Échap, ✕ ou clic à côté : fermeture.
 * - « ↗ Nouvel onglet » ouvre toujours le fichier dans Drive.
 * - FTSVisionneusePdf.disponible() est faux quand le navigateur ne sait pas
 *   afficher un PDF dans la page (téléphone / tablette Android) : l'appelant
 *   garde alors l'ouverture dans un nouvel onglet.
 *
 * Style autonome (ne dépend d'aucune feuille de style de page).
 * Nécessite auth.js.
 */
const FTSVisionneusePdf = (() => {
  const DRIVE = "https://www.googleapis.com/drive/v3";
  const PV = { liste: [], i: 0, url: null, jeton: 0 };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const CSS = `
.vpdf{position:fixed;inset:0;z-index:9000;background:rgba(20,22,26,.55);display:flex;align-items:center;justify-content:center;padding:24px;font-family:inherit}.vpdf[hidden]{display:none}
.vpdf-box{background:#fff;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.35);width:min(1100px,100%);height:100%;display:flex;flex-direction:column;overflow:hidden}
.vpdf-h{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid #E3E5E8}
.vpdf-b{border:1px solid #E3E5E8;background:#fff;border-radius:8px;padding:6px 10px;font-weight:700;font-size:.8rem;cursor:pointer;font-family:inherit;text-decoration:none;color:#222;white-space:nowrap;display:inline-block;line-height:1.3}
.vpdf-b:hover{background:#F4F5F7}.vpdf-b[hidden]{display:none}.vpdf-b:disabled{opacity:.35;cursor:default;background:#fff}
.vpdf-t{flex:1;min-width:0;overflow:hidden}.vpdf-t b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:.9rem}
.vpdf-t span{display:block;font-size:.7rem;color:#777;font-weight:600;white-space:nowrap}
.vpdf-c{flex:1;background:#525659;position:relative}.vpdf-f{border:0;width:100%;height:100%;display:block}
.vpdf-msg{color:#fff;padding:40px;text-align:center;line-height:1.6}`;

  function disponible() {
    // Faux sur Chrome Android / la plupart des téléphones : pas de lecteur PDF intégré.
    if (typeof navigator.pdfViewerEnabled === "boolean") return navigator.pdfViewerEnabled;
    return !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  }

  function monter() {
    let el = document.getElementById("vpdf");
    if (el) return el;
    if (!document.getElementById("vpdfCss")) {
      const s = document.createElement("style"); s.id = "vpdfCss"; s.textContent = CSS; document.head.appendChild(s);
    }
    el = document.createElement("div");
    el.id = "vpdf"; el.className = "vpdf"; el.hidden = true;
    el.innerHTML = `<div class="vpdf-box" role="dialog" aria-modal="true">
      <div class="vpdf-h">
        <button type="button" class="vpdf-b" data-v="prec" title="Document précédent (←)">◀</button>
        <button type="button" class="vpdf-b" data-v="suiv" title="Document suivant (→)">▶</button>
        <div class="vpdf-t"><b data-v="titre"></b><span data-v="sous"></span></div>
        <a class="vpdf-b" data-v="tel" download>⬇️ Télécharger</a>
        <a class="vpdf-b" data-v="drive" target="_blank" rel="noopener">↗ Nouvel onglet</a>
        <button type="button" class="vpdf-b" data-v="fermer" title="Fermer (Échap)">✕</button>
      </div>
      <div class="vpdf-c" data-v="corps"></div>
    </div>`;
    document.body.appendChild(el);
    const q = (k) => el.querySelector(`[data-v="${k}"]`);
    el.addEventListener("mousedown", (e) => { if (e.target === el) fermer(); });
    q("fermer").onclick = fermer;
    q("prec").onclick = () => aller(-1);
    q("suiv").onclick = () => aller(1);
    document.addEventListener("keydown", (e) => {
      if (el.hidden) return;
      if (e.key === "Escape") fermer();
      else if (e.key === "ArrowLeft") aller(-1);
      else if (e.key === "ArrowRight") aller(1);
    });
    return el;
  }

  function liberer() { if (PV.url) { URL.revokeObjectURL(PV.url); PV.url = null; } }
  function fermer() {
    const el = document.getElementById("vpdf");
    if (!el || el.hidden) return;
    el.hidden = true; PV.jeton++;
    el.querySelector('[data-v="corps"]').innerHTML = "";
    liberer();
    document.body.style.overflow = "";
  }
  function aller(pas) {
    const j = PV.i + pas;
    if (j < 0 || j >= PV.liste.length) return;
    PV.i = j; afficher();
  }

  async function lire(id) {
    for (let essai = 0; essai < 4; essai++) {
      const r = await fetch(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, { headers: { Authorization: "Bearer " + FTSAuth.getToken() } });
      if (r.status !== 429 || essai === 3) return r;
      await new Promise((ok) => setTimeout(ok, 700 * Math.pow(2, essai)));
    }
  }

  async function afficher() {
    const el = monter(), it = PV.liste[PV.i], q = (k) => el.querySelector(`[data-v="${k}"]`);
    const moi = ++PV.jeton;
    liberer();
    q("titre").textContent = it.titre || it.nom;
    q("sous").textContent = [it.sous, PV.liste.length > 1 ? `${PV.i + 1} / ${PV.liste.length}` : ""].filter(Boolean).join(" · ");
    q("prec").disabled = PV.i === 0;
    q("suiv").disabled = PV.i >= PV.liste.length - 1;
    q("prec").hidden = q("suiv").hidden = PV.liste.length < 2;
    q("drive").href = it.lien || `https://drive.google.com/file/d/${encodeURIComponent(it.id)}/view`;
    const tel = q("tel"); tel.hidden = true; tel.removeAttribute("href");
    q("corps").innerHTML = '<div class="vpdf-msg">Chargement du PDF…</div>';
    el.hidden = false; document.body.style.overflow = "hidden";
    try {
      const r = await lire(it.id);
      if (!r.ok) throw new Error(r.status === 404 ? "document introuvable (supprimé ou déplacé ?)" : `Drive a répondu ${r.status}`);
      const blob = await r.blob();
      if (moi !== PV.jeton) return;
      PV.url = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
      tel.href = PV.url; tel.download = it.nom || "document.pdf"; tel.hidden = false;
      q("corps").innerHTML = `<iframe class="vpdf-f" src="${PV.url}#navpanes=0&view=FitH" title="${esc(it.nom)}"></iframe>`;
    } catch (e) {
      if (moi !== PV.jeton) return;
      q("corps").innerHTML = `<div class="vpdf-msg">❌ Impossible d'afficher le PDF : ${esc(e.message)}.<br>Utilise « ↗ Nouvel onglet » pour l'ouvrir dans Drive.</div>`;
    }
  }

  function ouvrir(liste, i = 0) {
    if (!liste || !liste.length) return;
    PV.liste = liste; PV.i = Math.min(Math.max(0, i), liste.length - 1); afficher();
  }

  return { ouvrir, fermer, disponible };
})();
window.FTSVisionneusePdf = FTSVisionneusePdf;
