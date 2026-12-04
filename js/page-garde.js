/**
 * page-garde.js — Page de garde du dossier papier (micropieux).
 *
 * Reprend l'onglet « PdG Mpx » de l'Excel : infos du chantier en haut,
 * deux colonnes de cases à cocher à la main (documents / points faits),
 * observations, conducteur de travaux. Dessinée directement en A4 (canvas)
 * puis mise en PDF, comme le plan d'accès.
 *
 * Pieux (04/12/2026, maquette-page-garde-pieux.html) : onglet « Page Garde » de
 * l'Excel pieux — maître d'ouvrage, client, équipe / atelier, cases à cocher,
 * béton et déblais (quantités depuis la NDC), tableau Nombre / Ø / Lg max /
 * Armatures, démarrage, délais, date de fin, cadence, ordre d'exécution, arase.
 */
const FTSPageGarde = (() => {
  const GAUCHE = ["NOTE DE CALCUL", "PLAN", "LISTE MATÉRIEL", "PPSPS", "IMPLANTATION", "MICROPIEUX D'ESSAI"];
  const DROITE = ["ADMINISTRATIF", "POINT D'EAU", "DICT / RÉSEAUX", "ÉVAC. DES BOUES", "ÉVAC. DES DÉCHETS", "SONDAGE"];
  const GAUCHE_PIEUX = ["NOTE DE CALCUL", "PLAN", "PPSPS", "IMPLANTATION", "BÉTON"];
  const DROITE_PIEUX = ["ADMINISTRATIF", "POINT D'EAU", "DICT / RÉSEAUX", "IMPÉDANCES", "ÉVAC. DÉBLAIS"];
  const FOISONNEMENT = 1.6; // déblais = volume foré × 1,6 (Clément, 04/12/2026)

  function chargerImage(src) {
    return new Promise((ok, ko) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ko(new Error("Image illisible")); im.src = src; });
  }

  /**
   * @param {object} o { code, nom, adresse, commune, equipe, conducteur, telConducteur, logoSrc }
   * @returns {Promise<{blob: Blob, pages: Array}>}
   */
  async function pdf(o) {
    if (!window.jspdf) throw new Error("Outil PDF non chargé : recharge la page.");
    const PX = 8; // pixels par mm
    const page = document.createElement("canvas");
    page.width = 210 * PX; page.height = 297 * PX;
    const c = page.getContext("2d");
    c.fillStyle = "#fff"; c.fillRect(0, 0, page.width, page.height);
    const mm = (v) => v * PX;
    const police = (t, gras) => `${gras ? "bold " : ""}${mm(t)}px Arial, Helvetica, sans-serif`;
    const cadre = (x, y, w, h, { gris = false, ep = 0.35 } = {}) => {
      if (gris) { c.fillStyle = "#c8c8c8"; c.fillRect(mm(x), mm(y), mm(w), mm(h)); }
      c.lineWidth = mm(ep); c.strokeStyle = "#000"; c.strokeRect(mm(x), mm(y), mm(w), mm(h));
    };
    const texte = (t, x, y, w, h, { taille = 4, gras = false, centre = false } = {}) => {
      let fs = taille;
      c.font = police(fs, gras);
      while (c.measureText(t).width > mm(w - 4) && fs > 2) { fs -= 0.1; c.font = police(fs, gras); }
      c.fillStyle = "#000"; c.textBaseline = "middle"; c.textAlign = centre ? "center" : "left";
      c.fillText(t, centre ? mm(x + w / 2) : mm(x + 3), mm(y + h / 2));
    };

    const pointilles = (x1, y1, x2) => {
      c.save(); c.setLineDash([mm(0.8), mm(0.8)]); c.lineWidth = mm(0.2); c.strokeStyle = "#666";
      c.beginPath(); c.moveTo(mm(x1), mm(y1)); c.lineTo(mm(x2), mm(y1)); c.stroke(); c.restore();
    };
    // En-tête : logo + titre
    cadre(15, 15, 180, 30, { ep: 0.5 });
    cadre(15, 15, 46, 30, { ep: 0.5 });
    if (o.logoSrc) {
      try {
        const logo = await chargerImage(o.logoSrc);
        const r = Math.min(40 / logo.width, 25 / logo.height);
        c.drawImage(logo, mm(15 + (46 - logo.width * r) / 2), mm(15 + (30 - logo.height * r) / 2), mm(logo.width * r), mm(logo.height * r));
      } catch (e) {}
    }
    texte("DOSSIER CHANTIER", 61, 16, 134, 17, { taille: 9, gras: true, centre: true });
    texte(o.activite || "MICROPIEUX", 61, 31, 134, 11, { taille: 5.5, gras: true, centre: true }); // « BATTAGE » pour la fiche battu (01/12/2026)

    if (o.pieux) dessinerPieux(o, { c, mm, cadre, texte, pointilles });
    else {
      // Infos du chantier
      let y = 53;
      const ligne = (lib, val, h = 14, opt = {}) => {
        cadre(15, y, 50, h, { gris: true }); texte(lib, 15, y, 50, h, { taille: 3.6, gras: true });
        cadre(65, y, 130, h); texte(String(val || ""), 65, y, 130, h, { taille: opt.taille || 4.6, gras: !!opt.gras });
        y += h;
      };
      ligne("N° DOSSIER :", o.code, 12, { taille: 6, gras: true });
      ligne("CHANTIER :", o.nom, 10, { taille: 4.2, gras: true });
      cadre(15, y, 50, 14, { gris: true }); texte("ADRESSE :", 15, y, 50, 14, { taille: 3.6, gras: true });
      cadre(65, y, 130, 14); texte(String(o.adresse || ""), 65, y + 0.5, 130, 6.5, { taille: 4 }); texte(String(o.commune || ""), 65, y + 7, 130, 6.5, { taille: 4 });
      y += 14;
      ligne("ÉQUIPE :", o.equipe, 10, { taille: 4.2, gras: true });

      // Cases à cocher (à la main)
      y += 7;
      // Chaque case : le libellé et la case à cocher, puis une ligne pour écrire un mot si besoin
      const hL = 17, hHaut = 8.5, case_ = 6.5;
      const colonne = (x, w, libs) => libs.forEach((lib, i) => {
        const yy = y + i * hL;
        cadre(x, yy, w, hL);
        texte(lib, x, yy + 0.5, w - case_ - 6, hHaut, { taille: 3.8, gras: true });
        cadre(x + w - case_ - 3.5, yy + 1.5, case_, case_, { ep: 0.45 });
        c.save(); c.setLineDash([mm(1), mm(1)]); c.lineWidth = mm(0.2); c.strokeStyle = "#888";
        c.beginPath(); c.moveTo(mm(x + 3), mm(yy + hL - 2.5)); c.lineTo(mm(x + w - 3), mm(yy + hL - 2.5)); c.stroke(); c.restore();
      });
      colonne(15, 87, GAUCHE);
      colonne(108, 87, DROITE);
      y += GAUCHE.length * hL + 7;

      // Observations (lignes pour écrire)
      const hObs = 297 - 15 - 18 - 6 - y;
      cadre(15, y, 180, 9, { gris: true }); texte("OBSERVATIONS :", 15, y, 180, 9, { taille: 4, gras: true });
      cadre(15, y + 9, 180, hObs - 9);
      c.save(); c.setLineDash([mm(1), mm(1)]); c.lineWidth = mm(0.2); c.strokeStyle = "#777";
      for (let ly = y + 9 + 10; ly < y + hObs - 3; ly += 10) { c.beginPath(); c.moveTo(mm(18), mm(ly)); c.lineTo(mm(192), mm(ly)); c.stroke(); }
      c.restore();

      // Conducteur de travaux
      const yc = 297 - 15 - 18;
      cadre(15, yc, 70, 18, { gris: true }); texte("CONDUCTEUR DE TRAVAUX :", 15, yc, 70, 18, { taille: 4, gras: true });
      cadre(85, yc, 65, 18); texte(String(o.conducteur || ""), 85, yc, 65, 18, { taille: 4.6, gras: true });
      cadre(150, yc, 45, 18); texte(String(o.telConducteur || ""), 150, yc, 45, 18, { taille: 4.4, centre: true });
    }

    const img = page.toDataURL("image/jpeg", 0.92);
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
    doc.addImage(img, "JPEG", 0, 0, 210, 297);
    doc.setProperties({ title: `${o.code} - Page de garde` });
    return { blob: doc.output("blob"), pages: [{ img, hMm: 297, pleinePage: true }] };
  }

  /**
   * Corps de la page de garde PIEUX.
   * o.pieux = { moa, client, atelier, gps, demarrage, delais, dateFin, lignes: [{ nb, d, lgMax, fer }],
   *             total, betonTheo (m³), arase: true | false | null, observations }
   */
  function dessinerPieux(o, { c, mm, cadre, texte, pointilles }) {
    const x = o.pieux;
    let y = 49;
    const ligne = (lib, val, h, opt = {}) => {
      cadre(15, y, 46, h, { gris: true }); texte(lib, 15, y, 46, h, { taille: 3.2, gras: true });
      cadre(61, y, 134, h); texte(String(val || ""), 61, y, 134, h, { taille: opt.taille || 4, gras: opt.gras !== false });
      y += h;
    };
    ligne("N° DOSSIER :", o.code, 9, { taille: 5.2 });
    ligne("CHANTIER :", o.nom, 8);
    const adr = [o.adresse, o.commune].filter((v) => String(v || "").trim()).join(", ");
    ligne("ADRESSE :", adr + (x.gps ? `   ·   point GPS : ${x.gps}` : ""), 8, { taille: 3.6 });
    ligne("MAÎTRE D'OUVRAGE", x.moa, 8);
    ligne("CLIENT", x.client, 8);
    cadre(15, y, 46, 8, { gris: true }); texte("ÉQUIPE :", 15, y, 46, 8, { taille: 3.2, gras: true });
    cadre(61, y, 60, 8); texte(String(o.equipe || ""), 61, y, 60, 8, { taille: 4, gras: true });
    cadre(121, y, 28, 8, { gris: true }); texte("ATELIER :", 121, y, 28, 8, { taille: 3.2, gras: true });
    cadre(149, y, 46, 8); texte(String(x.atelier || ""), 149, y, 46, 8, { taille: 4, gras: true });
    y += 8 + 5;

    // Cases à cocher (au stylo) + béton / déblais
    const hC = 9, cs = 5;
    const caseC = (xx, yy) => cadre(xx, yy, cs, cs, { ep: 0.45 });
    const colonne = (x0, libs, extra) => libs.forEach((lib, i) => {
      const yy = y + i * hC;
      cadre(x0, yy, 88, hC);
      texte(lib, x0, yy, 60, hC, { taille: 3.4, gras: true });
      if (extra && extra[lib]) extra[lib](x0, yy);
      caseC(x0 + 88 - cs - 3, yy + (hC - cs) / 2);
    });
    const m3 = (v) => (v > 0 ? `${Math.round(v)} m³` : "");
    colonne(15, GAUCHE_PIEUX);
    colonne(107, DROITE_PIEUX, { "IMPÉDANCES": (x0, yy) => { texte("quantité :", x0 + 40, yy, 20, hC, { taille: 2.6 }); pointilles(x0 + 58, yy + hC - 2.5, x0 + 78); } });
    y += GAUCHE_PIEUX.length * hC;
    const hS = 22;
    const sous = (x0, lignes) => {
      cadre(x0, y, 88, hS);
      lignes.forEach(([lib, val], i) => {
        const yy = y + 1.5 + i * 5;
        texte(lib, x0, yy, 38, 5, { taille: 2.9 });
        pointilles(x0 + 38, yy + 4.3, x0 + 85);
        if (val) texte(val, x0 + 37, yy - 0.3, 48, 5, { taille: 3.2, gras: true });
      });
    };
    sous(15, [["Quantité prévisionnelle", m3(x.betonTheo)], ["Formule", ""], ["Fournisseur", ""], ["Contact", ""]]);
    sous(107, [["Quantité prévisionnelle", m3(x.betonTheo * FOISONNEMENT)], ["Fournisseur", ""], ["Contact", ""]]);
    y += hS + 5;

    // Tableau des pieux (NDC) + démarrage / délais / fin / cadence / ordre / arase
    const cols = [[15, 16, "Nombre"], [31, 19, "Diamètres"], [50, 22, "Longueur max"], [72, 52, "Armatures"]];
    const hT = 7.5;
    cols.forEach(([cx, w, lib]) => { cadre(cx, y, w, hT, { gris: true }); texte(lib, cx, y, w, hT, { taille: 2.9, gras: true, centre: true }); });
    const lignes = (x.lignes || []).slice(0, 8);
    const nL = Math.max(5, lignes.length);
    for (let i = 0; i < nL; i++) {
      const l = lignes[i] || {}, yy = y + hT * (i + 1);
      cols.forEach(([cx, w]) => cadre(cx, yy, w, hT));
      if (l.d) {
        texte(String(l.nb), 15, yy, 16, hT, { taille: 3.3, centre: true });
        texte(`Ø ${l.d}`, 31, yy, 19, hT, { taille: 3.3, centre: true });
        texte(l.lgMax ? `${String(Math.round(l.lgMax * 100) / 100).replace(".", ",")} m` : "", 50, yy, 22, hT, { taille: 3.3, centre: true });
        texte(String(l.fer || ""), 72, yy, 52, hT, { taille: 2.8 });
      }
    }
    let yb = y + hT * (nL + 1);
    if (x.total) { texte(x.total, 15, yb, 109, 5, { taille: 2.7 }); }
    const xd = 129;
    let yd = y + 1;
    const champ = (lib, val, rouge) => {
      if (rouge) { c.font = `bold ${mm(3)}px Arial, Helvetica, sans-serif`; c.fillStyle = "#D00"; c.textAlign = "left"; c.textBaseline = "middle"; c.fillText(lib, mm(xd + 3), mm(yd + 3.5)); } // « Cadence » en rouge comme l'Excel
      else texte(lib, xd, yd, 26, 7, { taille: 3, gras: true });
      pointilles(xd + 25, yd + 6, 195);
      if (val) texte(val, xd + 24, yd - 0.4, 42, 7, { taille: 3.2, gras: true });
      yd += 8;
    };
    champ("Démarrage :", x.demarrage); champ("Délais :", x.delais); champ("Date de fin :", x.dateFin); champ("Cadence :", "", true);
    texte("Ordre d'exécution :", xd, yd, 60, 7, { taille: 3, gras: true }); yd += 8;
    pointilles(xd + 3, yd + 2, 195); yd += 6; pointilles(xd + 3, yd + 2, 195); yd += 6;
    // Arase : case OUI / NON (pré-cochée d'après le recépage de l'ouverture)
    texte("Arase :", xd, yd, 20, 7, { taille: 3, gras: true });
    [["OUI", true, 150], ["NON", false, 170]].forEach(([lib, v, xx]) => {
      cadre(xx, yd + 1, cs, cs, { ep: 0.45 });
      if (x.arase === v) { c.lineWidth = mm(0.6); c.strokeStyle = "#000"; c.beginPath(); c.moveTo(mm(xx + 1), mm(yd + 3.6)); c.lineTo(mm(xx + 2.2), mm(yd + 5)); c.lineTo(mm(xx + 4.2), mm(yd + 2)); c.stroke(); }
      texte(lib, xx + cs, yd, 12, 7, { taille: 3, gras: true });
    });
    yd += 9;
    y = Math.max(yb + (x.total ? 6 : 2), yd) + 3;

    // Observations
    const yc = 297 - 15 - 14;
    const hObs = yc - 4 - y;
    cadre(15, y, 180, 7, { gris: true }); texte("OBSERVATIONS :", 15, y, 180, 7, { taille: 3.4, gras: true });
    cadre(15, y + 7, 180, hObs - 7);
    if (x.observations) {
      c.font = `${mm(3.2)}px Arial`; c.fillStyle = "#000"; c.textAlign = "left"; c.textBaseline = "top";
      const mots = String(x.observations).split(/\s+/); let l = "", ly = y + 9;
      mots.forEach((m) => { const t = l ? l + " " + m : m; if (c.measureText(t).width > mm(172)) { c.fillText(l, mm(19), mm(ly)); ly += 5; l = m; } else l = t; });
      if (l) c.fillText(l, mm(19), mm(ly));
    }
    for (let ly = y + 7 + 9; ly < y + hObs - 2; ly += 8) pointilles(18, ly, 192);

    // Conducteur de travaux
    cadre(15, yc, 60, 14, { gris: true }); texte("CONDUCTEUR DE TRAVAUX :", 15, yc, 60, 14, { taille: 3.6, gras: true });
    cadre(75, yc, 75, 14); texte(String(o.conducteur || ""), 75, yc, 75, 14, { taille: 4.2, gras: true });
    cadre(150, yc, 45, 14); texte(String(o.telConducteur || ""), 150, yc, 45, 14, { taille: 4, centre: true });
  }

  return { GAUCHE, DROITE, GAUCHE_PIEUX, DROITE_PIEUX, FOISONNEMENT, pdf };
})();

if (typeof window !== "undefined") window.FTSPageGarde = FTSPageGarde;
if (typeof module !== "undefined") module.exports = FTSPageGarde;
