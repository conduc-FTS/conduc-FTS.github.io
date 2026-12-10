/**
 * FTS Dashboard — couche de texte invisible sous les PDF « photo » (10/12/2026).
 *
 * La fiche de préparation et le plan d'accès sont des images (html2canvas /
 * canvas) collées dans un PDF : rien ne se sélectionne ni ne se copie. Ce module
 * relève le texte au moment où la page est dessinée et le réécrit en texte
 * INVISIBLE à la même place, comme un scan avec reconnaissance de texte :
 * le PDF garde exactement le même aspect, mais on peut sélectionner, copier-coller
 * et chercher (Ctrl+F).
 *
 * Élément relevé : { t, x, y, w, fs, gras, angle } en pixels de la source
 *   x, y = début de la ligne de base ; w = largeur dessinée ; fs = taille de police ;
 *   angle = rotation en radians (sens du canvas, horaire).
 */
const FTSPdfTexte = (() => {
  // Caractères connus de la police Helvetica standard des PDF (WinAnsi) ; les autres
  // sont remplacés ou retirés (le texte invisible ne sert qu'au copier-coller).
  const WIN = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
  const REMPLACE = { "−": "-", "→": "->", "←": "<-", "≈": "~", "≤": "<=", "≥": ">=", "Φ": "Ø", "φ": "ø", "✔": "x", "✓": "x", "✗": "x", "×": "x", " ": " ", " ": " ", "⟳": "" };
  function propre(t) {
    let s = "";
    for (const ch of String(t || "")) {
      if (REMPLACE[ch] != null) s += REMPLACE[ch];
      else if (ch.charCodeAt(0) <= 255 || WIN.has(ch)) s += ch;
    }
    return s.replace(/\s+/g, " ").trim();
  }

  /**
   * Texte d'un élément HTML affiché (avant html2canvas), mot à mot regroupé par
   * ligne. Coordonnées en px CSS relatives au coin haut-gauche de `racine`.
   */
  function releverDom(racine) {
    const base = racine.getBoundingClientRect();
    const items = [];
    const ajouter = (t, r, cs) => {
      const s = propre(t);
      if (!s || r.width < 0.5 || r.height < 0.5) return;
      const fs = parseFloat(cs.fontSize) || r.height * 0.8;
      const gras = (parseInt(cs.fontWeight, 10) || 400) >= 600;
      // ligne de base ≈ milieu de la boîte + 35 % de la taille de police
      items.push({ t: s, x: r.left - base.left, y: r.top - base.top + r.height / 2 + fs * 0.35, w: r.width, fs, gras, angle: 0 });
    };
    const marcheur = document.createTreeWalker(racine, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const range = document.createRange();
    for (let n = marcheur.nextNode(); n; n = marcheur.nextNode()) {
      const el = n.parentElement;
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || parseFloat(cs.opacity) === 0) continue;
      // Mots de ce nœud, regroupés par ligne (même hauteur à l'écran)
      const txt = n.nodeValue, re = /\S+/g;
      let ligne = null, m;
      const fermer = () => { if (ligne) ajouter(ligne.t, { left: ligne.l, top: ligne.top, width: ligne.r - ligne.l, height: ligne.h }, cs); ligne = null; };
      while ((m = re.exec(txt))) {
        range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        if (!r.width && !r.height) continue;
        if (ligne && Math.abs(r.top - ligne.top) < Math.max(2, r.height * 0.5)) {
          ligne.t += " " + m[0]; ligne.r = Math.max(ligne.r, r.right);
        } else { fermer(); ligne = { t: m[0], l: r.left, r: r.right, top: r.top, h: r.height }; }
      }
      fermer();
    }
    // Valeurs des champs (au cas où la fiche en contient)
    racine.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select").forEach((el) => {
      const v = el.tagName === "SELECT" ? (el.selectedOptions[0] || {}).text : el.value;
      if (v) ajouter(v, el.getBoundingClientRect(), getComputedStyle(el));
    });
    return items;
  }

  /**
   * Espionne un contexte canvas : chaque fillText est relevé (position, taille,
   * rotation) avant d'être dessiné. `dx`, `dy` : décalage à ajouter (contexte d'un
   * canvas temporaire recopié plus tard sur la page). Retourne la fonction qui
   * rend le contexte à son état normal.
   */
  function espionnerCanvas(ctx, items, dx = 0, dy = 0) {
    const fillText = ctx.fillText;
    ctx.fillText = function (t, x, y, maxW) {
      try {
        const s = propre(t);
        if (s) {
          const m = ctx.getTransform();
          const ech = Math.hypot(m.a, m.b) || 1;
          const fs = parseFloat((/(\d+(?:\.\d+)?)px/.exec(ctx.font) || [])[1]) || 10;
          const w = Math.min(ctx.measureText(String(t)).width, maxW || Infinity);
          // Ramène au début de la ligne de base, dans le repère local
          let lx = x, ly = y;
          if (ctx.textAlign === "center") lx -= w / 2; else if (ctx.textAlign === "right" || ctx.textAlign === "end") lx -= w;
          if (ctx.textBaseline === "middle") ly += fs * 0.35; else if (ctx.textBaseline === "top" || ctx.textBaseline === "hanging") ly += fs * 0.8;
          else if (ctx.textBaseline === "bottom" || ctx.textBaseline === "ideographic") ly -= fs * 0.2;
          const p = m.transformPoint(new DOMPoint(lx, ly));
          items.push({ t: s, x: p.x + dx, y: p.y + dy, w: w * ech, fs: fs * ech, gras: /bold|[6-9]00/.test(ctx.font), angle: Math.atan2(m.b, m.a) });
        }
      } catch (e) { /* le relevé ne doit jamais empêcher le dessin */ }
      return fillText.apply(this, arguments);
    };
    return () => { ctx.fillText = fillText; };
  }

  /**
   * Écrit les éléments relevés en texte invisible sur la page courante du PDF.
   * @param {object} o { mmParPx, x0, y0 } : conversion px source → mm et origine
   */
  function ecrire(doc, items, { mmParPx, x0 = 0, y0 = 0 }) {
    if (!items || !items.length) return;
    const PT_PAR_MM = 72 / 25.4;
    items.forEach((it) => {
      try {
        const fsPt = it.fs * mmParPx * PT_PAR_MM;
        if (!(fsPt > 0.5)) return;
        doc.setFont("helvetica", it.gras ? "bold" : "normal");
        doc.setFontSize(fsPt);
        const naturel = doc.getTextWidth(it.t);
        const cible = it.w * mmParPx;
        const echelle = naturel > 0 && cible > 0 ? Math.min(3, Math.max(0.3, cible / naturel)) : 1;
        doc.text(it.t, x0 + it.x * mmParPx, y0 + it.y * mmParPx, {
          renderingMode: "invisible", horizontalScale: echelle,
          ...(it.angle ? { angle: (-it.angle * 180) / Math.PI } : {}),
        });
      } catch (e) { console.warn("Texte PDF ignoré :", it.t, e); }
    });
    doc.setFont("helvetica", "normal");
  }

  return { releverDom, espionnerCanvas, ecrire, propre };
})();
if (typeof window !== "undefined") window.FTSPdfTexte = FTSPdfTexte;
