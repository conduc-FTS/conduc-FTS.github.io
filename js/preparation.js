/**
 * preparation.js — Fiche de préparation de chantier (micropieux)
 *
 * Moteur de calcul + lecture de la note de calcul collée depuis Excel +
 * enregistrement de la préparation dans le dossier Drive du chantier
 * ({chantier}/PREPARATION/preparation.json).
 *
 * Règles validées par Clément (06/11/2026) :
 *  - Tubes : longueur retenue = retouche du pieu, sinon longueur par
 *    diamètre, sinon longueur NDC. Découpe en tubes de la longueur max de
 *    la foreuse (selon sa course), complément avec le plus petit tube
 *    accepté qui couvre le reste (reste < 1 m → tube de 1,5 m).
 *  - Tubes secondaires : en tête de pieu, sur la longueur de la NDC, ils
 *    S'AJOUTENT aux tubes principaux.
 *  - Platine : barre → percée (table des perçages), jamais de collerette ;
 *    sans barre → Ø du plus gros tube du pieu, principal ou secondaire
 *    (02/12/2026). Le mot « collerette » n'est plus écrit (10/11/2026).
 *  - Ciment théorique : (section forage − section acier du tube principal)
 *    × longueur × dosage × (1 + surconsommation). Barres et tubes
 *    secondaires négligés.
 *  - As de carreau (pointes) : 1 par pieu au Ø du tube principal + 1 au Ø du
 *    tube secondaire s'il y en a un.
 *  - Tubes pastillés : lignes ajoutées à la main uniquement.
 *  - Fiche : tubes principaux (tous les Ø), puis TUBAGE (tubes
 *    secondaires), puis tubes pastillés (10/11/2026).
 *
 * Les fonctions de calcul sont pures (testables sans navigateur).
 */
const FTSPreparation = (() => {
  const NOM_DOSSIER = "PREPARATION";
  const NOM_FICHIER = "preparation.json";
  const TYPES_BARRE = ["GEWI", "DYWIDAG"];
  const DIAMETRES_TUBE = [60, 73, 88.9, 114, 127, 139.7, 177.8];
  // Code couleur des diamètres (identique à l'onglet NDC de l'Excel FTS)
  const COULEURS_TUBE = { 73: "#FFFF00", 88.9: "#00B050", 114: "#00B0F0", 127: "#7030A0", 139.7: "#FF0000", 177.8: "#FFC000" };
  const EPS = 1e-6;

  // ── Outils ──────────────────────────────────────────────────────
  function nombre(v) {
    if (v === "" || v == null) return "";
    if (typeof v === "number") return Number.isFinite(v) ? v : "";
    const t = String(v).replace(/ /g, " ").trim().replace(/\s/g, "").replace(",", ".");
    if (!/^-?\d*\.?\d+(e-?\d+)?$/i.test(t)) return "";
    const n = parseFloat(t);
    return Number.isFinite(n) ? n : "";
  }
  const arrondi = (n, d = 2) => Math.round(n * Math.pow(10, d)) / Math.pow(10, d);
  function fr(n, d) {
    if (n === "" || n == null) return "";
    const v = d == null ? arrondi(n, 3) : arrondi(n, d);
    return String(v).replace(".", ",");
  }
  function majuscules(s) { return String(s == null ? "" : s).replace(/ /g, " ").trim().replace(/\s+/g, " ").toUpperCase(); }
  function sansAccent(s) { return majuscules(s).normalize("NFD").replace(/[̀-ͯ]/g, ""); }
  // Repère tel qu'écrit dans la NDC (« Mp1 ») ; comparaison sans casse ni espaces
  function repere(s) { return String(s == null ? "" : s).replace(/\u00a0/g, " ").trim().replace(/\s+/g, " "); }
  function cleRep(s) { return repere(s).toUpperCase().replace(/\s+/g, ""); }
  /** Tri naturel des repères : MP2 avant MP10, puis les autres préfixes */
  function compareReperes(a, b) {
    return String(a).localeCompare(String(b), "fr", { numeric: true, sensitivity: "base" });
  }
  function couleurTube(d) { return COULEURS_TUBE[nombre(d)] || ""; }

  // ── Tubes ───────────────────────────────────────────────────────
  /** Longueurs de tube acceptées par une foreuse dont la longueur max est `max` */
  function tubesAcceptes(max) {
    const m = nombre(max);
    if (!(m > 0)) return [];
    return m > 1.5 ? [m, 1.5] : [m];
  }
  /**
   * Découpe une longueur en tubes.
   * @returns {number[]} longueurs des tubes, du plus long au plus court
   */
  function decoupe(longueur, max) {
    const L = nombre(longueur), M = nombre(max);
    if (!(L > 0) || !(M > 0)) return [];
    const n = Math.floor(L / M + EPS);
    const tubes = Array(n).fill(M);
    const reste = arrondi(L - n * M, 3);
    if (reste > EPS) {
      const acceptes = tubesAcceptes(M).slice().sort((a, b) => a - b);
      tubes.push(acceptes.find((t) => t + EPS >= reste) || M);
    }
    return tubes;
  }
  function texteDecoupe(tubes) { return tubes.length ? tubes.map((t) => fr(t)).join(" + ") : "—"; }

  // ── Pieux ───────────────────────────────────────────────────────
  function pieuVide() {
    return {
      rep: "", charge: "", traction: "", forage: "", tubeD: "", tubeE: "", longNdc: "", longMain: "",
      platine: "", tubeSecD: "", tubeSecE: "", tubeSecL: "", barreType: "", barreD: "", barreL: "",
    };
  }
  /** Longueur retenue d'un pieu (m) et son origine : "main" | "diametre" | "ndc" */
  function longueurRetenue(p, longParDiam) {
    if (nombre(p.longMain) !== "") return { L: nombre(p.longMain), origine: "main" };
    const parD = longParDiam ? nombre(longParDiam[String(nombre(p.tubeD))]) : "";
    if (parD !== "") return { L: parD, origine: "diametre" };
    return { L: nombre(p.longNdc), origine: "ndc" };
  }
  /** Coiffe de la platine (texte de la fiche) */
  function coiffePlatine(p, percagePour) {
    const barre = nombre(p.barreD);
    if (barre > 0) {
      const pc = percagePour ? nombre(percagePour(barre)) : "";
      return pc !== "" ? `PERCE EN ${fr(pc)}mm` : `PERCE (barre Ø${fr(barre)} : perçage à définir)`;
    }
    // Sans barre : Ø du plus gros tube du pieu, principal ou secondaire (Clément, 02/12/2026)
    const dMax = Math.max(Number(nombre(p.tubeD)) || 0, Number(nombre(p.tubeSecD)) || 0);
    return dMax > 0 ? `Ø ${fr(dMax)}` : "";
  }
  /**
   * Section de platine écrite comme sur la fiche (17/11/2026) : « 200² x 20 »
   * (« 200 x 250 x 20 » si les deux côtés diffèrent). Accepte 200x200x20,
   * 200²x20, 200 X 200 X 20…
   */
  function sectionPlatine(s) {
    const t = String(s || "").replace(/\s+/g, "").replace(/[X×*]/g, "x").replace(/,/g, ".");
    if (!t) return "";
    const n = "(\\d+(?:\\.\\d+)?)";
    let m = t.match(new RegExp(`^${n}x${n}x${n}$`));
    if (m) return m[1] === m[2] ? `${frv(m[1])}² x ${frv(m[3])}` : `${frv(m[1])} x ${frv(m[2])} x ${frv(m[3])}`;
    m = t.match(new RegExp(`^${n}²x${n}$`));
    if (m) return `${frv(m[1])}² x ${frv(m[2])}`;
    return String(s).replace(/\s+/g, " ").trim();
  }
  const frv = (x) => String(x).replace(".", ",");

  // ── Écriture sur la fiche (règle unique, 17/11/2026) ──────────────
  // Quantités « 36 u », diamètres « Ø 88,9 », longueurs « 1,5 ML », virgule partout.
  function fr1(n) { const v = nombre(n); return v === "" ? "" : v.toFixed(1).replace(".", ","); }
  function texteD(d) { const v = nombre(d); return v === "" ? "" : `Ø ${fr(v)}`; }
  function texteL(l) { const v = nombre(l); return v === "" ? "" : `${fr1(v)} ML`; }
  /** Ø d'un tube sur la fiche : diamètre extérieur seul, épaisseur seulement si le même Ø existe en deux épaisseurs */
  function texteTube(t) { return `${texteD(t.d)}${t.ep && nombre(t.e) !== "" ? ` x ${fr(t.e)}` : ""}`; }
  /**
   * Mise en forme d'une case tapée à la main, en sortant de la case.
   * @param {string} type  "u" quantité · "ML" longueur · "D" diamètre · "TU" Ø de tube (épaisseur retirée) · "PL" section de platine
   */
  function formaterSaisie(type, texte) {
    const v = String(texte == null ? "" : texte).replace(/ /g, " ").trim();
    if (!v) return "";
    const num = (x) => { const t = String(x).replace(/\s/g, "").replace(",", "."); return /^\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null; };
    if (type === "u") { const q = num(v.replace(/\s*u$/i, "")); return q === null ? v : `${fr(q)} u`; }
    if (type === "ML") { const q = num(v.replace(/\s*ml?$/i, "")); return q === null ? v : `${fr1(q)} ML`; }
    if (type === "PL") return sectionPlatine(v);
    if (type === "TU") {
      const m = v.replace(/Ø|ø/g, "").trim().match(/^(\d+(?:[.,]\d+)?)(?:\s*[xX×*]\s*\d+(?:[.,]\d+)?)?$/);
      return m ? `Ø ${frv(m[1])}` : v;
    }
    if (type === "D") {
      const brut = v.replace(/Ø|ø/g, "").trim();
      if (/^\d+([.,]\d+)?$/.test(brut)) return `Ø ${frv(brut)}`;
      if (!/Ø/.test(v) && /\d/.test(v)) return v.replace(/(\d)/, "Ø $1").replace(/\.(\d)/g, ",$1");
      return v;
    }
    return v;
  }

  // ── Calcul complet des fournitures ─────────────────────────────
  /**
   * @param {object} prep   préparation (voir nouvellePreparation)
   * @param {object} ctx    { tubeMax, percagePour(barre), ciment:{sac, sacsPalette}, dosage }
   */
  function calculer(prep, ctx) {
    const pieux = (prep.ndc && prep.ndc.pieux) || [];
    const longParDiam = (prep.ndc && prep.ndc.longParDiam) || {};
    const tubeMax = nombre(ctx.tubeMax);
    // Ø forage : celui de chaque pieu (NDC), sinon celui du chantier (17/11/2026)
    const forageChantier = nombre(prep.ndc && prep.ndc.forage) || 250;
    const tubes = new Map();      // "D|E|L" (principal) · "D|E|L|S" (tubage) · "D|L|P" (pastillé) → { d, e, l, qte, pastille, sec }
    const platines = new Map();   // "section|coiffe"
    const centreurs = new Map();  // "forage|tubeD"
    const barres = new Map();     // "type|D|L"
    const detail = [];
    let lineaire = 0, volume = 0;
    const ajoute = (map, cle, base) => { const x = map.get(cle) || { ...base, qte: 0 }; x.qte++; map.set(cle, x); };
    pieux.forEach((p) => {
      const forageMm = nombre(p.forage) > 0 ? nombre(p.forage) : forageChantier;
      const sForage = Math.PI * Math.pow(forageMm / 1000, 2) / 4;
      const { L, origine } = longueurRetenue(p, longParDiam);
      const d = nombre(p.tubeD);
      const t = d > 0 ? decoupe(L, tubeMax) : [];
      const e = nombre(p.tubeE);
      t.forEach((l) => ajoute(tubes, `${d}|${e}|${l}`, { d, e, l, pastille: false, sec: false }));
      const ds = nombre(p.tubeSecD), es = nombre(p.tubeSecE);
      const ts = ds > 0 ? decoupe(nombre(p.tubeSecL), tubeMax) : [];
      ts.forEach((l) => ajoute(tubes, `${ds}|${es}|${l}|S`, { d: ds, e: es, l, pastille: false, sec: true }));
      const coiffe = coiffePlatine(p, ctx.percagePour);
      const section = sectionPlatine(p.platine);
      if (section || coiffe) ajoute(platines, `${section}|${coiffe}`, { section, coiffe });
      // As de carreau (pointes) : un par tube principal, et un de plus par tube secondaire, au Ø du tube
      if (d > 0) ajoute(centreurs, `${forageMm}|${d}`, { forage: forageMm, d });
      if (ds > 0) ajoute(centreurs, `${forageMm}|${ds}`, { forage: forageMm, d: ds });
      const bd = nombre(p.barreD);
      if (bd > 0) {
        const type = majuscules(p.barreType) || "GEWI";
        ajoute(barres, `${type}|${bd}|${nombre(p.barreL)}`, { type, d: bd, l: nombre(p.barreL) });
      }
      if (L > 0) {
        lineaire += L;
        const sAcier = d > 0 && e > 0 ? Math.PI * (Math.pow(d / 1000, 2) - Math.pow((d - 2 * e) / 1000, 2)) / 4 : 0;
        volume += L * Math.max(0, sForage - sAcier);
      }
      detail.push({ rep: p.rep, L, origine, tubes: t, tubesSec: ts, coiffe });
    });

    (prep.pastilles && prep.pastilles.actif ? prep.pastilles.lignes || [] : []).forEach((x) => {
      const d = nombre(x.d), l = nombre(x.l), q = nombre(x.qte);
      if (d > 0 && l > 0 && q > 0) {
        const cle = `${d}|${l}|P`;
        const y = tubes.get(cle) || { d, l, pastille: true, sec: false, qte: 0 };
        y.qte += q; tubes.set(cle, y);
      }
    });

    // Épaisseur écrite sur la fiche seulement si un même Ø (même groupe) existe en deux épaisseurs (17/11/2026)
    const epaisseurs = new Map();
    tubes.forEach((t) => { if (t.pastille) return; const k = `${t.sec ? "S" : ""}|${t.d}`; const s = epaisseurs.get(k) || new Set(); s.add(t.e); epaisseurs.set(k, s); });
    tubes.forEach((t) => { t.ep = !t.pastille && epaisseurs.get(`${t.sec ? "S" : ""}|${t.d}`).size > 1; });
    const tri = (a, b) => groupeTube(a) - groupeTube(b) || a.d - b.d || (nombre(a.e) || 0) - (nombre(b.e) || 0) || b.l - a.l;
    const surconso = nombre(prep.ciment && prep.ciment.surconso);
    const dosage = nombre(ctx.dosage) || 1200;
    const kg = volume * dosage * (1 + (surconso === "" ? 0 : surconso) / 100);
    const sac = nombre(ctx.ciment && ctx.ciment.sac);
    const sacsPalette = nombre(ctx.ciment && ctx.ciment.sacsPalette);
    const sacs = sac > 0 ? Math.ceil(kg / sac - EPS) : "";
    const palettes = sacs !== "" && sacsPalette > 0 ? Math.ceil(sacs / sacsPalette - EPS) : "";

    return {
      nbPieux: pieux.length,
      lineaire: arrondi(lineaire, 3),
      tubes: [...tubes.values()].sort(tri),
      platines: [...platines.values()].sort((a, b) => a.coiffe.localeCompare(b.coiffe, "fr", { numeric: true })),
      centreurs: [...centreurs.values()].sort((a, b) => a.d - b.d || a.forage - b.forage),
      barres: [...barres.values()].sort((a, b) => a.type.localeCompare(b.type) || a.d - b.d),
      ciment: { volume: arrondi(volume, 3), kg: Math.round(kg), sacs, palettes, sac, sacsPalette, surconso, dosage },
      detail,
    };
  }

  /**
   * Tubes pour la fiche : calculés (avec marge) + ajoutés à la main, regroupés
   * par Ø / longueur / pastillé.
   */
  function tubesFiche(calc, prep) {
    const m = new Map();
    const marges = prep.marges || {};
    calc.tubes.forEach((t) => {
      const q = Math.max(0, t.qte + (nombre(marges[cleArticle("tube", t)]) || 0));
      const k = `${t.d}|${t.ep ? t.e : ""}|${t.l}|${t.pastille ? "P" : t.sec ? "S" : ""}`;
      const x = m.get(k) || { d: t.d, e: t.e, ep: !!t.ep, l: t.l, pastille: t.pastille, sec: !!t.sec, qte: 0 };
      x.qte += q; m.set(k, x);
    });
    (prep.tubesManuels || []).forEach((t) => {
      const d = nombre(t.d), l = nombre(t.l), q = nombre(t.qte);
      if (!(d > 0 && l > 0 && q > 0)) return;
      const k = `${d}||${l}|`;
      const x = m.get(k) || { d, e: "", ep: false, l, pastille: false, sec: false, qte: 0 };
      x.qte += q; m.set(k, x);
    });
    // Ordre de la fiche : tubes principaux (tous les Ø), puis TUBAGE, puis pastillés
    return [...m.values()].filter((x) => x.qte > 0)
      .sort((a, b) => groupeTube(a) - groupeTube(b) || a.d - b.d || (nombre(a.e) || 0) - (nombre(b.e) || 0) || a.l - b.l);
  }
  /** 0 = tube principal · 1 = tubage (tube secondaire) · 2 = tube pastillé */
  function groupeTube(t) { return t.pastille ? 2 : t.sec ? 1 : 0; }

  /** Clé stable d'un article (pour les marges) */
  function cleArticle(type, a) {
    // L'épaisseur n'entre dans la clé que si elle est écrite sur la fiche (marges des anciennes fiches conservées)
    if (type === "tube") return `tube|${a.d}|${a.l}${a.pastille ? "|P" : a.sec ? "|S" : ""}${a.ep ? `|e${a.e}` : ""}`;
    if (type === "platine") return `platine|${a.section}|${a.coiffe}`;
    if (type === "centreur") return `centreur|${a.forage}|${a.d}`;
    if (type === "barre") return `barre|${a.type}|${a.d}|${a.l}`;
    return type;
  }

  /** Diamètres de tube principal présents dans la NDC, avec nombre de pieux et longueurs NDC min/max */
  function diametresPresents(pieux) {
    const m = new Map();
    (pieux || []).forEach((p) => {
      const d = nombre(p.tubeD);
      if (!(d > 0)) return;
      const x = m.get(d) || { d, e: nombre(p.tubeE), nb: 0, min: Infinity, max: -Infinity };
      x.nb++;
      const L = nombre(p.longNdc);
      if (L !== "") { x.min = Math.min(x.min, L); x.max = Math.max(x.max, L); }
      m.set(d, x);
    });
    return [...m.values()].sort((a, b) => a.d - b.d).map((x) => ({ ...x, min: x.min === Infinity ? "" : x.min, max: x.max === -Infinity ? "" : x.max }));
  }

  // ── Lecture de la note de calcul collée depuis Excel ───────────
  const CHAMPS = [
    { k: "rep", lib: "Repère" },
    { k: "charge", lib: "Charge ELS (t)" },
    { k: "traction", lib: "Traction" },
    { k: "forage", lib: "Ø forage" },
    { k: "tubeD", lib: "Tube Ø (mm)" },
    { k: "tubeE", lib: "Tube épaisseur (mm)" },
    { k: "longNdc", lib: "Longueur (m)" },
    { k: "platine", lib: "Platine" },
    { k: "tubeSecD", lib: "Tube sec. Ø" },
    { k: "tubeSecE", lib: "Tube sec. épaisseur" },
    { k: "tubeSecL", lib: "Tube sec. longueur" },
    { k: "barreType", lib: "Barre type" },
    { k: "barreD", lib: "Barre Ø" },
    { k: "barreL", lib: "Barre longueur" },
  ];
  // Ordre des colonnes de l'onglet « A-5 TABLEAU RECAP » (si aucune entête n'est collée)
  const ORDRE_A5 = ["rep", "charge", "", "forage", "tubeD", "tubeE", "longNdc", "", "platine", "tubeSecD", "tubeSecE", "tubeSecL", "", "barreType", "barreD", "barreL", ""];
  // « ANNEXE E : TABLEAU RECAPITULATIF DES MICROPIEUX » (NDC FTS, toujours la même) :
  // A repère · B charge · C traction (ignorée) · D Ø forage · E-F tube · G longueur ·
  // H platine · I-K tube secondaire · L colonne masquée · M-O barres
  const ORDRE_ANNEXE_E = ["rep", "charge", "", "forage", "tubeD", "tubeE", "longNdc", "platine", "tubeSecD", "tubeSecE", "tubeSecL", "", "barreType", "barreD", "barreL"];
  // Même tableau copié sans la colonne masquée L
  const ORDRE_ANNEXE_E_SANS_L = ORDRE_ANNEXE_E.filter((k, i) => i !== 11);
  const ressemblePlatine = (v) => /\d\s*[²2]?\s*[xX×*]\s*\d/.test(String(v || ""));

  /**
   * Lignes d'en-tête de la NDC (au-dessus du tableau) : indice, DDC, nombre de micropieux.
   * @returns {{ infos: {indice?, ddc?, nbMpx?}, reste: string[][] }}
   */
  function lireEnteteNdc(brutes) {
    const infos = {}, reste = [];
    const apres = (cells, i) => { for (let j = i + 1; j < cells.length; j++) { const v = String(cells[j] || "").trim(); if (v) return v; } return ""; };
    brutes.forEach((cells) => {
      let info = false;
      cells.forEach((c, i) => {
        const t = sansAccent(c).replace(/\s*:\s*$/, "");
        if (/^INDICE( DE LA)? NOTE$/.test(t)) { const v = apres(cells, i); if (v) infos.indice = v; info = true; }
        else if (/^DDC$/.test(t)) { const v = apres(cells, i); if (v) infos.ddc = v; info = true; }
        else if (/^NOMBRE DE (MPX|MICROPIEUX)$/.test(t)) { const v = nombre(apres(cells, i)); if (v !== "") infos.nbMpx = v; info = true; }
        else if (/^(REFERENCE|TYPE DE MICROPIEUX)$/.test(t) || /^ANNEXE|TABLEAU RECAPITULATIF/.test(t)) info = true;
      });
      if (!info) reste.push(cells);
    });
    return { infos, reste };
  }
  /**
   * Découpe un collage Excel. Les cellules qui contiennent un retour à la
   * ligne arrivent entre guillemets : elles restent entières (20/11/2026).
   */
  function decouperLignes(texte) {
    const s = String(texte || "").replace(/\r\n?/g, "\n");
    const lignes = [];
    let ligne = [], cel = "", i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '"' && cel === "") {
        let j = i + 1, v = "", ferme = false;
        while (j < s.length) {
          if (s[j] === '"') {
            if (s[j + 1] === '"') { v += '"'; j += 2; continue; }
            if (j + 1 >= s.length || s[j + 1] === "\t" || s[j + 1] === "\n") { ferme = true; j++; break; }
          }
          v += s[j]; j++;
        }
        if (ferme) { cel = v; i = j; continue; }
        cel += c; i++; continue;
      }
      if (c === "\t") { ligne.push(cel); cel = ""; i++; continue; }
      if (c === "\n") { ligne.push(cel); cel = ""; lignes.push(ligne); ligne = []; i++; continue; }
      cel += c; i++;
    }
    if (cel !== "" || ligne.length) { ligne.push(cel); lignes.push(ligne); }
    return lignes;
  }
  function estLigneEntete(cells) {
    const t = sansAccent(cells.join(" "));
    return /MICROPIEU|CHARGE|DIAMETRE|EPAISSEUR|PLATINE|BARRE|FORAGE|LONG/.test(t) && !cells.some((c) => /^\s*MP\s*\d/i.test(c));
  }
  /** Devine le champ d'une colonne à partir de son entête (ligne du haut + sous-entête) */
  function deviner(haut, bas) {
    const h = sansAccent(haut), b = sansAccent(bas), t = `${h} ${b}`;
    // Longueur partielle (neutralisée, ancrage…) : ignorée — la longueur du pieu est la longueur totale / moyenne indicative (17/11/2026)
    if (/PASTILL|ANCRAGE|ARASE|SUBSTRATUM|NEUTRALIS|LIBRE|SCELLEMENT/.test(t)) return "";
    if (/SECONDAIRE/.test(h)) {
      if (/EPAIS/.test(b)) return "tubeSecE";
      if (/LG|LONG/.test(b)) return "tubeSecL";
      return "tubeSecD";
    }
    if (/BARRE/.test(h)) {
      if (/TYPE/.test(b)) return "barreType";
      if (/LG|LONG/.test(b)) return "barreL";
      return "barreD";
    }
    if (/TYPE DE TUBE|TUBE PRINCIPAL/.test(h)) return /EPAIS/.test(b) ? "tubeE" : "tubeD";
    if (/MICROPIEU|^N°/.test(h) || /^N°$/.test(b)) return "rep";
    if (/TRACTION/.test(t)) return ""; // colonne C : ignorée (quasiment jamais utilisée)
    if (/CHARGE|ELS/.test(t)) return "charge";
    if (/PLATINE/.test(t)) return "platine";
    if (/FORAGE/.test(t)) return "forage";
    if (/LONG/.test(t)) return "longNdc";
    if (/EPAIS/.test(t)) return "tubeE";
    if (/DIAMETRE/.test(t)) return "tubeD";
    return "";
  }

  /**
   * Analyse un collage Excel.
   * @returns {{ colonnes: string[], lignes: string[][], entete: boolean, nbColonnes: number, infos: object, format: string }}
   *   colonnes[i] = champ deviné pour la colonne i ("" = ignorée)
   */
  function analyserCollage(texte) {
    const lu = lireEnteteNdc(decouperLignes(texte).filter((c) => c.some((x) => String(x).trim() !== "")));
    const brutes = lu.reste;
    const entetes = [];
    let i = 0;
    while (i < brutes.length && i < 3 && estLigneEntete(brutes[i])) { entetes.push(brutes[i]); i++; }
    const lignes = brutes.slice(i);
    const nbColonnes = Math.max(0, ...brutes.map((c) => c.length));
    let colonnes, format = "entete";
    if (entetes.length) {
      const haut = entetes[0], bas = entetes[1] || [];
      let porte = "";
      colonnes = [];
      for (let c = 0; c < nbColonnes; c++) {
        const hh = String(haut[c] || "").trim();
        const bb = String(bas[c] || "").trim();
        if (hh) porte = hh; else if (!bb) porte = "";
        colonnes.push(deviner(hh || (bb ? porte : ""), bb));
      }
      // un même champ ne peut être attribué qu'une fois (on garde le premier)
      const vus = new Set();
      colonnes = colonnes.map((k) => (k && !vus.has(k) ? (vus.add(k), k) : ""));
    } else {
      // Sans entête : tableau Annexe E (platine en H) ou ancien onglet A-5 (platine en I)
      const platineEn = (c) => lignes.filter((l) => ressemblePlatine(l[c])).length;
      const ordre = platineEn(7) >= platineEn(8) && platineEn(7) > 0 ? (nbColonnes === 14 ? ORDRE_ANNEXE_E_SANS_L : ORDRE_ANNEXE_E)
        : platineEn(8) > 0 ? ORDRE_A5 : ORDRE_ANNEXE_E;
      format = ordre === ORDRE_A5 ? "a5" : "annexeE";
      colonnes = Array.from({ length: nbColonnes }, (_, c) => ordre[c] || "");
    }
    return { colonnes, lignes, entete: entetes.length > 0, nbColonnes, infos: lu.infos, format };
  }

  /**
   * Transforme les lignes collées en pieux, d'après la correspondance des colonnes.
   * @returns {{ pieux: object[], ignorees: number, note: string }}
   */
  function lirePieux(lignes, colonnes) {
    const pieux = [];
    let ignorees = 0, note = "";
    lignes.forEach((cells) => {
      const p = pieuVide();
      colonnes.forEach((k, c) => {
        if (!k) return;
        const v = cells[c] == null ? "" : String(cells[c]).replace(/ /g, " ").trim();
        if (k === "rep") p.rep = repere(v);
        else if (k === "platine") p.platine = v;
        else if (k === "barreType") p.barreType = majuscules(v);
        else if (k === "traction") p.traction = majuscules(v);
        else p[k] = nombre(v);
      });
      const L = nombre(p.longNdc);
      const vide = !p.rep || /#N\/?A/i.test(p.rep) || !(L > 0 || nombre(p.tubeD) > 0);
      if (vide) {
        const texteLong = cells.map((x) => String(x || "").trim()).find((x) => x.length > 25 && /[a-z]/i.test(x));
        if (texteLong && !note) note = texteLong;
        else if (cells.some((x) => String(x || "").trim())) ignorees++;
        return;
      }
      if (nombre(p.forage) !== "" && p.forage < 5) p.forage = arrondi(p.forage * 1000, 1); // 0,25 m → 250 mm
      if (p.barreD !== "" && !p.barreType) p.barreType = "GEWI";
      if (!(nombre(p.barreD) > 0)) { p.barreType = ""; p.barreD = ""; p.barreL = ""; }
      if (!(nombre(p.tubeSecD) > 0)) { p.tubeSecD = ""; p.tubeSecE = ""; p.tubeSecL = ""; }
      pieux.push(p);
    });
    return { pieux, ignorees, note };
  }

  /**
   * Fusionne des pieux collés dans la liste existante.
   * mode "ajouter" : nouveaux repères ajoutés, existants mis à jour (la retouche
   * de longueur est perdue : le pieu reprend la longueur de son diamètre).
   * mode "remplacer" : la liste devient celle du collage.
   */
  function fusionner(existants, colles, mode) {
    const parRep = new Map((existants || []).map((p) => [cleRep(p.rep), p]));
    const nouveaux = [], misAJour = [], retires = [];
    if (mode === "remplacer") {
      const repsColles = new Set(colles.map((p) => cleRep(p.rep)));
      (existants || []).forEach((p) => { if (!repsColles.has(cleRep(p.rep))) retires.push(p.rep); });
      dedoublonner(colles).forEach((p) => (parRep.has(cleRep(p.rep)) ? misAJour : nouveaux).push(p.rep));
      return { pieux: dedoublonner(colles).sort((a, b) => compareReperes(a.rep, b.rep)), nouveaux, misAJour, retires, inchanges: 0 };
    }
    const resultat = new Map(parRep);
    dedoublonner(colles).forEach((p) => {
      const k = cleRep(p.rep);
      if (resultat.has(k)) misAJour.push(p.rep); else nouveaux.push(p.rep);
      resultat.set(k, { ...p, longMain: "" });
    });
    const inchanges = (existants || []).length - misAJour.length;
    return { pieux: [...resultat.values()].sort((a, b) => compareReperes(a.rep, b.rep)), nouveaux, misAJour, retires, inchanges };
  }
  function dedoublonner(pieux) {
    const m = new Map();
    pieux.forEach((p) => m.set(cleRep(p.rep), p));
    return [...m.values()];
  }

  // ── Préparation (données) ───────────────────────────────────────
  function nouvellePreparation(meta) {
    meta = meta || {};
    return {
      version: 1,
      indice: 1,
      majLe: "",
      infos: {
        adresse: meta.adresse || "", commune: meta.commune || "", conducteur: "",
        dateConnue: false, date: "", duree: meta.dureeChantier || "", dureeUnite: "JOUR(S)", priseMateriel: "DEPÔT",
      },
      equipe: { chef: "" },
      materiel: {
        foreuse: "", reglage: "standard", injection: "", presse: "", cuveGnr: "OUI", cuveEau: "OUI", caisseFlexible: "",
        elevateur: "", compresseur: "", groupe: "", pelle: "", pelleLivraison: "", godet: false,
      },
      // Implantation et évacuation des boues : OUI / NON, à compléter sur chaque nouvelle fiche (17/11/2026)
      remarques: { objectif: "", essais: "Aucun", essaiOui: false, essaiNb: 1, implantation: "", boues: "", dechets: "À NOTRE CHARGE", outils: [{ outil: "", diam: "" }], divers: "" },
      ndc: { indice: "", ddc: "", forage: 250, pieux: [], longParDiam: {}, note: "" },
      pastilles: { actif: false, lignes: [] },
      tubesManuels: [],
      // Lignes tapées directement sur la fiche (3 cases comme la fiche : Qté, Ø / section, longueur / coiffe…)
      // tubes = tubes principaux ; tubage et pastilles = rubriques TUBAGE et TUBES PASTILLÉS (17/11/2026)
      lignes: { platines: [], centreurs: [], tubes: [], tubage: [], pastilles: [], barres: [] },
      ciment: { type: "32.5", surconso: "", premiereLivraison: "", palettesFiche: "" },
      marges: {},
      // Cases changées à la main sur la fiche : { champ: { avant } } (repère jaune + « revenir »)
      mains: {},
    };
  }
  /**
   * Libellé d'un relevé d'envoi écrit avant le 17/11/2026 → libellé actuel
   * (virgule, « Ø 114 » au lieu de « Ø 114.0 », platines « 200² x 20 ») :
   * évite de faux changements au prochain envoi.
   */
  function cleRecapActuelle(k) {
    let m = String(k).match(/^(Tubes|Tubage) Ø (\d+(?:\.\d+)?)( pastillés)? x (\d+(?:\.\d+)?) ML(.*)$/);
    if (m) return `${m[1]} ${texteD(parseFloat(m[2]))}${m[3] || ""} x ${texteL(parseFloat(m[4]))}${m[5]}`;
    m = String(k).match(/^(Barres .* Ø [\d,]+) x (\d+\.\d+) ML(.*)$/);
    if (m) return `${m[1]} x ${texteL(parseFloat(m[2]))}${m[3]}`;
    m = String(k).match(/^Platines ([\d\s.,xX×²*]+?)( (?:ø|perce).*|)(\s\(\d+\))?$/i);
    if (m && /\d/.test(m[1])) return `Platines ${sectionPlatine(m[1])}${m[2]}${m[3] || ""}`;
    return k;
  }
  /** Complète une préparation lue (ancienne version / champs manquants) */
  function normaliser(p, meta) {
    const base = nouvellePreparation(meta);
    p = p || {};
    const sansCollerette = (k) => String(k).replace(/COLLERETTE /gi, "");
    const marges = {};
    Object.entries(p.marges || {}).forEach(([k, v]) => { marges[sansCollerette(k)] = v; });
    const materiel = { ...base.materiel, ...(p.materiel || {}) };
    // Cuve à eau : OUI / NON comme la cuve GNR (anciennes fiches : « 1 » ou vide → OUI)
    if (!/^(OUI|NON)$/i.test(String(materiel.cuveEau || "").trim())) materiel.cuveEau = "OUI";
    if (!/^(OUI|NON)$/i.test(String(materiel.cuveGnr || "").trim())) materiel.cuveGnr = "OUI";
    // Envoi enregistré avant le retrait du mot « collerette » : mêmes libellés qu'aujourd'hui (pas de faux changement)
    const envoi = p.envoi && p.envoi.indice ? { historique: [], recap: [], ...p.envoi } : null;
    if (envoi) {
      envoi.recap = (envoi.recap || []).map(([k, v]) => [cleRecapActuelle(sansCollerette(k)), k === "Cuve à eau" && !/^(OUI|NON)$/i.test(String(v || "").trim()) ? "OUI" : v]);
      envoi.surligne = (envoi.surligne || []).map((k) => cleRecapActuelle(sansCollerette(k)));
      // Fiche sans NDC envoyée avant le 17/11/2026 : « 0 Pal » imprimé ; la case est maintenant vide (pas un changement)
      envoi.recap = envoi.recap.map(([k, v]) => [k, /^Ciment (total|1ère livraison)$/.test(k) && /^0 Pal$/.test(String(v || "").trim()) ? "" : v]);
    }
    // Marges des platines : section écrite « 200² x 20 » depuis le 17/11/2026
    Object.keys(marges).forEach((k) => {
      const m = k.match(/^platine\|([^|]*)\|(.*)$/);
      if (m) { const k2 = `platine|${sectionPlatine(m[1])}|${m[2]}`; if (k2 !== k) { marges[k2] = marges[k]; delete marges[k]; } }
    });
    // Outils de forage : plusieurs lignes (anciennes fiches : un seul outil + Ø)
    const re0 = p.remarques || {};
    const outils = Array.isArray(re0.outils) && re0.outils.length ? re0.outils.map((o) => ({ outil: String(o.outil || ""), diam: o.diam == null ? "" : String(o.diam) }))
      : [{ outil: String(re0.outil || ""), diam: re0.outilDiam == null ? "" : String(re0.outilDiam) }];
    const lignes = {};
    ["platines", "centreurs", "tubes", "tubage", "pastilles", "barres"].forEach((s) => {
      lignes[s] = ((p.lignes && p.lignes[s]) || []).map((l) => ({ c: [0, 1, 2].map((i) => String((l.c || [])[i] == null ? "" : l.c[i])) }));
    });
    return {
      ...base, ...p,
      infos: { ...base.infos, ...(p.infos || {}) },
      equipe: { ...base.equipe, ...(p.equipe || {}) },
      materiel,
      // Anciennes fiches : implantation / boues / déchets gardent leur valeur enregistrée
      remarques: essais(sansAncienOutil({ ...base.remarques, ...re0, outils }), p.remarques),
      ndc: { ...base.ndc, ...(p.ndc || {}), pieux: ((p.ndc && p.ndc.pieux) || []).map((x) => ({ ...pieuVide(), ...x })) },
      pastilles: { ...base.pastilles, ...(p.pastilles || {}) },
      tubesManuels: Array.isArray(p.tubesManuels) ? p.tubesManuels : [],
      lignes,
      ciment: { ...base.ciment, ...(p.ciment || {}) },
      marges,
      mains: p.mains && typeof p.mains === "object" ? p.mains : {},
      envoi,
    };
  }

  // ── Fiche de préparation BATTU (30/11/2026, maquette-prepa-battu.html) ──
  // Rangée dans le même preparation.json, sous « battu ». Tout se remplit à la main
  // (pas de note de calcul en battage). Même forme que la fiche micropieux (infos,
  // équipe, matériel, remarques, lignes, indice, envoi, mains) pour réutiliser l'écran,
  // l'aperçu et l'envoi ; le plan d'accès est celui du chantier (commun aux activités).
  const SECTIONS_BATTU = ["profiles", "bastaings"];
  const COLONNES_BATTU = { profiles: 4, bastaings: 2 };
  function nouvelleBattu(meta) {
    const b = nouvellePreparation(meta);
    b.type = "battu";
    b.materiel = { ...b.materiel, marteau: "", rallonge: "", caisseFlexible: "" };
    // remarques.divers = case « Observation » de la fiche battu
    b.remarques = { ...b.remarques, objectif: "", objectifUnite: "PAR JOUR", implantation: "", dechets: "À NOTRE CHARGE", divers: "" };
    b.lignes = { profiles: [], bastaings: [] };
    return b;
  }
  function normaliserBattu(p, meta) {
    const base = nouvelleBattu(meta);
    p = p || {};
    const lignes = {};
    SECTIONS_BATTU.forEach((s) => {
      const n = COLONNES_BATTU[s];
      lignes[s] = ((p.lignes && p.lignes[s]) || []).map((l) => ({ c: Array.from({ length: n }, (_, i) => String((l.c || [])[i] == null ? "" : l.c[i])) }));
    });
    const envoi = p.envoi && p.envoi.indice ? { historique: [], recap: [], ...p.envoi } : null;
    return {
      ...base, ...p,
      type: "battu",
      infos: { ...base.infos, ...(p.infos || {}) },
      equipe: { ...base.equipe, ...(p.equipe || {}) },
      materiel: { ...base.materiel, ...(p.materiel || {}) },
      remarques: { ...base.remarques, ...(p.remarques || {}) },
      ndc: base.ndc, pastilles: base.pastilles, tubesManuels: [], ciment: base.ciment, marges: {},
      lignes,
      mains: p.mains && typeof p.mains === "object" ? p.mains : {},
      envoi,
    };
  }

  // ── Fiche de préparation PIEUX (04/12/2026, maquette-prepa-pieux.html) ──
  // Modèle : Excel « LISTE BESOINS CHANTIER-PTC ». Rangée dans le même preparation.json,
  // sous « pieux » (comme le battu). Le bloc « Information pieux » vient de la NDC pieux
  // (ndc-pieux.json) ; seul le nombre de pieux est recopié dans la fiche (résumé Supervision).
  // Règles de Clément (04/12/2026) : vis de 5 m, outil (rockbit) de 3 m, 1 outil par Ø ;
  // vis par Ø = (Lg max − 3 m d'outil) / 5, arrondi au-dessus (ex. 22 m → 4 vis + 1 outil).
  // Dépôt = chargé au dépôt ; Chantier = récupéré sur un autre chantier (lequel : « prov »).
  const DIAMETRES_PIEUX = [320, 420, 520, 620, 720, 820];
  const FAMILLES_PIEUX = [
    { k: "vis", lib: "VIS", long: "5 m" },
    { k: "plats", lib: "ROCKBIT PLATS", long: "3 m", outil: true },
    { k: "type3", lib: "ROCKBIT TYPE 3", long: "3 m", outil: true },
    { k: "conique", lib: "ROCKBIT CONIQUE", long: "3 m", outil: true },
    { k: "guides", lib: "GUIDES", long: "" },
  ];
  const LONG_VIS = 5, LONG_OUTIL = 3;
  const TYPES_PIEUX = ["PTC", "PTC Type 3"];
  const INTERNE_PIEUX = [
    { des: "Pompe à béton", dep: "✔" }, { des: "Rack manches à béton", dep: "✔" }, { des: "Pelle 14T", dep: "" },
    { des: "Container", dep: "✔" }, { des: "Cuve GNR", dep: "✔" },
  ];
  /** Nombre de vis de 5 m pour forer `lgMax` m avec l'outil de 3 m en pied */
  function visPour(lgMax) {
    const L = nombre(lgMax);
    if (!(L > 0)) return "";
    return Math.max(0, Math.ceil((L - LONG_OUTIL) / LONG_VIS - EPS));
  }
  /** Ø présents dans la NDC pieux : [{ d, nb, lgMax }] triés */
  function diametresNdcPieux(pieux) {
    const m = new Map();
    (pieux || []).forEach((p) => {
      const d = nombre(p.phi); if (!(d > 0)) return;
      const x = m.get(d) || { d, nb: 0, lgMax: 0 };
      x.nb++; const L = nombre(p.long); if (L > x.lgMax) x.lgMax = L;
      m.set(d, x);
    });
    return [...m.values()].sort((a, b) => a.d - b.d);
  }
  /** Lignes Ø de la fiche : les 6 Ø de l'Excel + ceux de la NDC qui n'y sont pas */
  function diametresFichePieux(pieux) {
    return [...new Set([...DIAMETRES_PIEUX, ...diametresNdcPieux(pieux).map((x) => x.d)])].sort((a, b) => a - b);
  }
  // main : quantité Dépôt tapée à la main (même vide) → plus recalculée depuis la NDC (vis)
  const caseQte = (x) => ({ dep: x && x.dep != null ? String(x.dep) : "", chant: x && x.chant != null ? String(x.chant) : "", prov: x && x.prov != null ? String(x.prov) : "", ...(x && x.main ? { main: true } : {}) });
  function nouvellePieux(meta) {
    const b = nouvellePreparation(meta);
    b.type = "pieux";
    b.infos = { ...b.infos, dateChargement: "" };
    b.materiel = { foreuse: "", typePieux: "PTC" };
    b.outils = {}; FAMILLES_PIEUX.forEach((f) => { b.outils[f.k] = {}; });
    b.rallonges = [{ long: "", dep: "", chant: "", prov: "" }];
    b.interne = INTERNE_PIEUX.map((x) => ({ des: x.des, dep: x.dep, chant: "", prov: "" }));
    b.externe = [{ des: "Nacelle", val: "" }];
    b.conso = [];
    b.remarques = { divers: "" };
    b.lignes = {};
    b.nbNdc = 0;
    return b;
  }
  function normaliserPieux(p, meta) {
    const base = nouvellePieux(meta);
    p = p || {};
    const outils = {};
    FAMILLES_PIEUX.forEach((f) => {
      outils[f.k] = {};
      const src = (p.outils && p.outils[f.k]) || {};
      Object.keys(src).forEach((d) => { outils[f.k][d] = caseQte(src[d]); });
    });
    const lignesQ = (l, def) => (Array.isArray(l) ? l : def).map((x) => ({ des: String((x && x.des) || ""), ...caseQte(x) }));
    const envoi = p.envoi && p.envoi.indice ? { historique: [], recap: [], ...p.envoi } : null;
    return {
      ...base, ...p,
      type: "pieux",
      infos: { ...base.infos, ...(p.infos || {}) },
      equipe: { ...base.equipe, ...(p.equipe || {}) },
      materiel: { ...base.materiel, ...(p.materiel || {}) },
      remarques: { ...base.remarques, ...(p.remarques || {}) },
      outils,
      rallonges: (Array.isArray(p.rallonges) ? p.rallonges : base.rallonges).map((x) => ({ long: String((x && x.long) || ""), ...caseQte(x) })),
      interne: lignesQ(p.interne, base.interne),
      externe: (Array.isArray(p.externe) ? p.externe : base.externe).map((x) => ({ des: String((x && x.des) || ""), val: String((x && x.val) || "") })),
      conso: lignesQ(p.conso, []),
      ndc: base.ndc, pastilles: base.pastilles, tubesManuels: [], ciment: base.ciment, marges: {}, lignes: {},
      nbNdc: Number(p.nbNdc) || 0,
      mains: p.mains && typeof p.mains === "object" ? p.mains : {},
      envoi,
    };
  }

  function sansAncienOutil(re) { delete re.outil; delete re.outilDiam; return re; }
  /** Micropieux d'essai : interrupteur oui / non + nombre (anciennes fiches : déduit du texte) */
  function essais(re, lu) {
    if (!lu || lu.essaiOui == null) {
      const m = String(re.essais || "").match(/(\d+)/);
      re.essaiOui = !!m && Number(m[1]) > 0;
      re.essaiNb = m ? Number(m[1]) || 1 : 1;
    }
    re.essaiNb = Math.max(1, Math.round(nombre(re.essaiNb) || 1));
    re.essais = texteEssais(re);
    return re;
  }
  function texteEssais(re) { return re && re.essaiOui ? `${Math.max(1, Math.round(nombre(re.essaiNb) || 1))} U` : "Aucun"; }
  /** Épaisseur déjà utilisée dans la NDC pour ce diamètre (la plus fréquente, tube principal ou secondaire) */
  function epaisseurPour(pieux, d) {
    const v = nombre(d);
    if (!(v > 0)) return "";
    const compte = new Map();
    (pieux || []).forEach((p) => {
      [[p.tubeD, p.tubeE], [p.tubeSecD, p.tubeSecE]].forEach(([dd, ee]) => {
        if (nombre(dd) === v && nombre(ee) > 0) compte.set(nombre(ee), (compte.get(nombre(ee)) || 0) + 1);
      });
    });
    let best = "", n = 0;
    compte.forEach((c, e) => { if (c > n) { best = e; n = c; } });
    return best;
  }

  // ── Envoi (lot 3a) ──────────────────────────────────────────────
  const DESTINATAIRES = ["m.delarche@fts-btp.fr", "e.doux@fts-btp.fr"];
  /** Liste d'adresses saisie (séparées par ; , espace ou retour ligne) */
  function adresses(texte) {
    return String(texte || "").split(/[;,\s]+/).map((x) => x.trim()).filter(Boolean);
  }
  const adresseValide = (a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a);
  /** Nom de fichier sans accent ni caractère interdit */
  function nomFichier(t) {
    return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  }
  function nomPdf(code, indice, type) { return `${nomFichier(code)}_Fiche-preparation${type === "battu" ? "-battu" : type === "pieux" ? "-pieux" : ""}_Ind${nomFichier(indice)}.pdf`; }
  /** Indice proposé pour le prochain envoi */
  function prochainIndice(prep, modifiee) {
    const e = prep.envoi;
    if (!e || !e.indice) return prep.indice === "" || prep.indice == null ? 1 : prep.indice;
    if (!modifiee) return e.indice;
    const n = Number(e.indice);
    return Number.isFinite(n) ? n + 1 : e.indice;
  }
  /**
   * Changements entre deux relevés de la fiche ([libellé, valeur] dans l'ordre de la fiche).
   * @returns {string[]} lignes « libellé : avant → après »
   */
  function comparer(avant, apres) {
    const a = new Map((avant || []).map(([k, v]) => [k, v]));
    const b = new Map((apres || []).map(([k, v]) => [k, v]));
    const vide = (v) => v == null || v === "";
    const out = [];
    for (const [k, v] of b) {
      const old = a.get(k);
      if (!a.has(k) || vide(old)) { if (!vide(v)) out.push(`${k} : ${v}${a.has(k) ? "" : " (ajouté)"}`); }
      else if (vide(v)) out.push(`${k} : supprimé (était ${old})`);
      else if (String(old) !== String(v)) out.push(`${k} : ${v} au lieu de ${old}`);
    }
    for (const [k, old] of a) if (!b.has(k) && !vide(old)) out.push(`${k} : supprimé (était ${old})`);
    return out;
  }

  // ── Drive ───────────────────────────────────────────────────────
  async function dossierPreparation(chantierId) {
    return FTSDrive.findOrCreateFolder(NOM_DOSSIER, chantierId);
  }
  // Données de l'appli (01/12/2026) : preparation.json, ndc-pieux.json et photos du plan
  // rangés dans PREPARATION › « _données appli », pour que le dossier PREPARATION
  // ne montre que les PDF utiles (fiche, plan d'accès, page de garde).
  const NOM_DONNEES = "_données appli";
  const estDonneeAppli = (n) => n === NOM_FICHIER || n === "ndc-pieux.json" || /^plan-acces-vue\d+\.jpg$/i.test(n);
  const dejaRange = new Set();
  /** Dossier « _données appli » du chantier ; la 1re fois, y range les fichiers restés à la racine de PREPARATION */
  async function dossierDonnees(chantierId) {
    const prepId = await dossierPreparation(chantierId);
    const id = await FTSDrive.findOrCreateFolder(NOM_DONNEES, prepId);
    if (!dejaRange.has(chantierId)) {
      dejaRange.add(chantierId);
      try { await rangerDonnees(prepId, id); } catch (e) { console.warn("Rangement des données de préparation :", e); }
    }
    return id;
  }
  async function rangerDonnees(prepId, donneesId) {
    const fichiers = (await FTSDrive.listFilesInFolder(prepId)).filter((f) => estDonneeAppli(f.name));
    for (const f of fichiers) {
      if (await FTSDrive.deplacerFichier(f.id, donneesId, prepId)) continue;
      // Drive refuse de le déplacer : pour les .json, copie (si pas déjà faite) puis on essaie d'effacer l'ancien
      if (/\.json$/i.test(f.name)) {
        if (!(await FTSDrive.findFilesExact(f.name, donneesId)).length) {
          const t = await FTSDrive.downloadFileText(f.id);
          await FTSDrive.uploadFile(new Blob([t], { type: "application/json" }), f.name, "application/json", donneesId);
        }
        try { await FTSDrive.deleteFile(f.id); } catch (e) {}
      }
    }
  }
  /** @returns {Promise<object|null>} préparation enregistrée, ou null */
  async function lire(chantierId) {
    const dossierId = await dossierDonnees(chantierId);
    const fichiers = await FTSDrive.findFilesExact(NOM_FICHIER, dossierId);
    if (!fichiers.length) return null;
    const texte = await FTSDrive.downloadFileText(fichiers[0].id);
    try { return texte ? JSON.parse(texte) : null; } catch (e) { throw new Error("Le fichier de préparation est illisible."); }
  }
  /**
   * Résumé de la fiche, rangé dans les métadonnées du dossier chantier : la
   * liste « Préparation » de la Supervision l'affiche sans ouvrir chaque fiche.
   */
  function resume(prep) {
    const p = prep || {};
    const inf = p.infos || {}, ma = p.materiel || {};
    return {
      etat: p.envoi && p.envoi.indice ? (p.envoi.modifieApres ? "modifiee" : "envoyee") : "encours",
      indice: p.indice === "" || p.indice == null ? "" : p.indice,
      dateConnue: !!inf.dateConnue, date: inf.dateConnue ? inf.date || "" : "",
      chef: (p.equipe && p.equipe.chef) || "", conducteur: inf.conducteur || "",
      nbPieux: p.type === "pieux" ? Number(p.nbNdc) || 0 : ((p.ndc && p.ndc.pieux) || []).length, foreuse: ma.foreuse || "",
      envoi: p.envoi ? { indice: p.envoi.indice || "", le: p.envoi.le || "" } : null,
      majLe: p.majLe || "",
    };
  }
  /**
   * @param {object} prep  préparation du chantier (fiche micropieux) ; prep.battu = fiche battu
   * @param {{battuSeul?: boolean, pieuxSeul?: boolean}} [opts] chantier d'une seule activité (battage ou pieux) :
   *   sa fiche fait l'état « Préparation » du chantier ; prep.pieux = fiche pieux (04/12/2026)
   */
  async function enregistrer(chantierId, prep, opts = {}) {
    const dossierId = await dossierDonnees(chantierId);
    const data = { ...prep, majLe: new Date().toISOString() };
    if (data.battu) { const { plan, ...b } = data.battu; data.battu = { ...b, majLe: data.majLe }; } // plan : celui du chantier, pas recopié
    if (data.pieux) { const { plan, ...b } = data.pieux; data.pieux = { ...b, majLe: data.majLe }; }
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    await FTSDrive.uploadFile(blob, NOM_FICHIER, "application/json", dossierId, { remplacerSiExiste: true });
    // Résumé dans les métadonnées du chantier (non bloquant : la fiche est déjà enregistrée)
    let meta = null;
    try {
      meta = await FTSDrive.getMetadonneesChantier(chantierId);
      const src = opts.pieuxSeul && data.pieux ? data.pieux : opts.battuSeul && data.battu ? data.battu : data;
      meta = { ...meta, preparation: resume(src) };
      if (data.battu) meta.preparationBattu = resume(data.battu); else delete meta.preparationBattu;
      if (data.pieux) meta.preparationPieux = resume(data.pieux); else delete meta.preparationPieux;
      // Le conducteur de la fiche devient le conducteur du chantier (liste « Mes chantiers »)
      const cond = String((src.infos && src.infos.conducteur) || "").trim();
      if (cond) meta.conducteur = cond;
      // Point GPS du plan d'accès : gardé aussi sur le chantier
      const gps = data.plan && data.plan.gps && typeof FTSPlanAcces !== "undefined" ? FTSPlanAcces.lireGps(data.plan.gps) : null;
      if (gps) meta.gps = FTSPlanAcces.texteGps(gps);
      await FTSDrive.setMetadonneesChantier(chantierId, meta);
    } catch (e) {
      console.warn("Résumé de la préparation non écrit dans le chantier :", e);
      meta = null;
    }
    return { data, meta };
  }

  /** Libellés du nouveau relevé qui ont changé (ou sont nouveaux) : cases à surligner sur la fiche */
  function clesChangees(avant, apres) {
    const a = new Map((avant || []).map(([k, v]) => [k, v == null ? "" : String(v)]));
    const out = new Set();
    for (const [k, v] of apres || []) {
      const val = v == null ? "" : String(v);
      if (a.has(k) ? a.get(k) !== val : val !== "") out.add(k);
    }
    return out;
  }

  return {
    NOM_DOSSIER, NOM_FICHIER, TYPES_BARRE, DIAMETRES_TUBE, COULEURS_TUBE, CHAMPS, ORDRE_A5, ORDRE_ANNEXE_E, groupeTube,
    nombre, fr, arrondi, majuscules, compareReperes, couleurTube, cleRep,
    tubesAcceptes, decoupe, texteDecoupe, pieuVide, longueurRetenue, coiffePlatine, sectionPlatine,
    fr1, texteD, texteL, texteTube, formaterSaisie, cleRecapActuelle,
    calculer, cleArticle, diametresPresents, tubesFiche,
    analyserCollage, lirePieux, fusionner,
    nouvellePreparation, normaliser, lire, enregistrer, resume, NOM_DONNEES, dossierDonnees,
    SECTIONS_BATTU, COLONNES_BATTU, nouvelleBattu, normaliserBattu,
    DIAMETRES_PIEUX, FAMILLES_PIEUX, TYPES_PIEUX, LONG_VIS, LONG_OUTIL, visPour, diametresNdcPieux, diametresFichePieux, nouvellePieux, normaliserPieux,
    DESTINATAIRES, adresses, adresseValide, nomFichier, nomPdf, prochainIndice, comparer, clesChangees, texteEssais, epaisseurPour,
  };
})();

if (typeof window !== "undefined") window.FTSPreparation = FTSPreparation;
if (typeof module !== "undefined") module.exports = FTSPreparation;
