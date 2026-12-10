/**
 * sheets.js — Suivi chantier via Google Sheets (matériel + personnel + production).
 *
 * Un seul classeur par chantier, nommé "Suivi {NOM DU CHANTIER}",
 * déposé directement dans le dossier du chantier sur Drive.
 * Trois onglets de pointage/suivi :
 *   - "Materiel"   : Date | Machine | Statut | FTS/LOC
 *   - "Personnel"  : Date | Nom | Type | GD
 *   - "Production" : Date | Nb pieux | Longueur totale (m) | Longueur moyenne/jour (m)
 *
 * Le Pointage Matériel/Personnel affiché côté conducteur est extrait
 * directement de ces onglets (via listerPointageToutesChantiers), et
 * non plus de Google Agenda : les Sheets sont déjà accessibles au
 * conducteur (propriétaire du dossier chantier), quel que soit le
 * compte Google du chef qui a soumis le rapport — ça évite d'avoir à
 * partager un agenda avec chaque nouveau chef un par un.
 *
 * Utilise l'API Google Sheets v4, avec le même token que Drive/Gmail
 * (scope spreadsheets ajouté à l'auth partagée).
 */

const FTSSheets = (() => {
  const API_BASE = "https://sheets.googleapis.com/v4/spreadsheets";
  const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";

  const ONGLET_MATERIEL = "Materiel";
  const ONGLET_PERSONNEL = "Personnel";
  const ONGLET_PRODUCTION = "Production";
  const ONGLET_PIEUX = "Pieux";
  // Ajoutés avec le rapport journalier v2 (créés automatiquement dans les
  // classeurs existants au premier rapport enregistré, via assurerOngletsPresents)
  const ONGLET_HORAIRES = "Horaires";
  const ONGLET_PANNES = "Pannes";
  const ONGLET_ARRETS = "Arrets";
  // Stock de fin de mois (tablette) : une ligne par article compté
  const ONGLET_STOCK = "Stock";
  // Rapport journalier PIEUX (20/11/2026) : onglets créés seulement sur les chantiers qui ont des pieux
  const ONGLET_PX = "Px";
  const ONGLET_BETON = "Beton";
  const ONGLET_DEBLAIS = "Deblais";

  /**
   * Remplace fetch() pour tous les appels Sheets/Drive de ce module.
   * Google limite le nombre de requêtes par minute (quota par défaut assez
   * bas) — dès qu'on ouvre plusieurs chantiers d'un coup (Vue d'ensemble,
   * Statistiques), il arrive de dépasser ce quota et de recevoir une
   * erreur 429 "Too Many Requests" totalement normale, pas une panne.
   * On réessaie automatiquement (attente croissante) avant d'abandonner,
   * pour que ces pics passent inaperçus au lieu de remonter à l'écran.
   */
  async function fetchAvecRetry(url, options, tentativesMax = 4) {
    let derniereReponse;
    for (let essai = 0; essai < tentativesMax; essai++) {
      derniereReponse = await fetch(url, options);
      if (derniereReponse.status !== 429 || essai === tentativesMax - 1) return derniereReponse;
      const attente = 600 * Math.pow(2, essai) + Math.random() * 300; // 600ms, 1.2s, 2.4s...
      await new Promise((resolve) => setTimeout(resolve, attente));
    }
    return derniereReponse;
  }

  function authHeader() {
    if (!window.FTSAuth || !FTSAuth.isSignedIn()) {
      throw new Error("Non connecté : impossible d'accéder à Google Sheets.");
    }
    return { Authorization: "Bearer " + FTSAuth.getToken() };
  }

  /**
   * Trouve le classeur de suivi d'un chantier dans son dossier Drive,
   * ou le crée avec ses deux onglets et leurs en-têtes s'il n'existe pas.
   *
   * @param {string} chantierFolderId  id du dossier du chantier sur Drive
   * @param {string} chantierName      nom complet du chantier (pour le titre du classeur)
   * @returns {Promise<string>} spreadsheetId
   */
  async function getOuCreerClasseurSuivi(chantierFolderId, chantierName) {
    const nomClasseur = `Suivi ${chantierName}`;

    // Chercher un classeur existant portant ce nom dans le dossier du chantier
    const q = encodeURIComponent(
      `name = '${nomClasseur.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.spreadsheet' and '${chantierFolderId}' in parents and trashed = false`
    );
    const resFind = await fetchAvecRetry(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id,name)&spaces=drive`, {
      headers: authHeader(),
    });
    if (!resFind.ok) throw new Error(`Erreur recherche classeur suivi : ${resFind.status}`);
    const dataFind = await resFind.json();
    if (dataFind.files && dataFind.files.length > 0) {
      const spreadsheetId = dataFind.files[0].id;
      await assurerOngletsPresents(spreadsheetId);
      return spreadsheetId;
    }

    // Sinon, créer le classeur avec ses deux onglets
    const resCreate = await fetchAvecRetry(API_BASE, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: { title: nomClasseur },
        sheets: [
          { properties: { title: ONGLET_MATERIEL } },
          { properties: { title: ONGLET_PERSONNEL } },
          { properties: { title: ONGLET_PRODUCTION } },
          { properties: { title: ONGLET_PIEUX } },
        ],
      }),
    });
    if (!resCreate.ok) {
      const err = await resCreate.json().catch(() => ({}));
      throw new Error(`Erreur création classeur suivi : ${err.error?.message || resCreate.status}`);
    }
    const created = await resCreate.json();
    const spreadsheetId = created.spreadsheetId;

    // Déplacer le classeur créé (à la racine du Drive par défaut) dans le dossier du chantier
    await fetchAvecRetry(`${DRIVE_API_BASE}/files/${spreadsheetId}?addParents=${chantierFolderId}&removeParents=root&fields=id,parents`, {
      method: "PATCH",
      headers: authHeader(),
    });

    // En-têtes des onglets
    await ecrireValeurs(spreadsheetId, `${ONGLET_MATERIEL}!A1:E1`, [["Date", "Machine", "Statut", "FTS/LOC", "N° machine"]]);
    await ecrireValeurs(spreadsheetId, `${ONGLET_PERSONNEL}!A1:E1`, [["Date", "Nom", "Type", "GD", "Heures"]]);
    await ecrireValeurs(spreadsheetId, `${ONGLET_PRODUCTION}!A1:E1`, [["Date", "Nb pieux", "Longueur totale (m)", "Longueur moyenne/jour (m)", "Nom du chef"]]);
    await ecrireValeurs(spreadsheetId, `${ONGLET_PIEUX}!A1:B1`, [["Date", "N° Pieu"]]);
    // Onglets Horaires / Pannes / Arrets (avec leurs en-têtes)
    await assurerOngletsPresents(spreadsheetId);

    return spreadsheetId;
  }

  const EN_TETES_ONGLETS = {
    [ONGLET_MATERIEL]: ["Date", "Machine", "Statut", "FTS/LOC", "N° machine", "Atelier"],
    [ONGLET_PERSONNEL]: ["Date", "Nom", "Type", "GD", "Heures", "Atelier"],
    [ONGLET_PRODUCTION]: ["Date", "Nb pieux", "Longueur totale (m)", "Longueur moyenne/jour (m)", "Nom du chef", "Atelier"],
    [ONGLET_PIEUX]: ["Date", "N° Pieu", "Atelier"],
    // « Personnel » en dernier : les classeurs existants gardent leurs colonnes (une ligne par personne depuis le 18/11/2026)
    [ONGLET_HORAIRES]: ["Date", "Aller depuis", "Départ aller", "Arrivée chantier", "Route aller (h)", "Départ chantier", "Retour vers", "Arrivée retour", "Route retour (h)", "Atelier", "Personnel"],
    [ONGLET_PANNES]: ["Date", "Machine", "Durée (h)", "Observations", "Atelier"],
    [ONGLET_ARRETS]: ["Date", "Motif", "Durée (h)", "Observations", "Atelier"],
    [ONGLET_STOCK]: ["Mois", "Date du comptage", "Article", "Diamètre", "Longueur", "Quantité", "Compté par", "Remarque", "Enregistré le"],
  };
  // Une ligne par pieu et par jour : un pieu reforé un autre jour a une ligne à chaque date,
  // son volume réel total = somme de ses lignes ; « Reforages » = nombre de R à cette date.
  const EN_TETES_PIEUX = {
    [ONGLET_PX]: ["Date", "N° Px", "Type", "Ø EXE (mm)", "Lg EXE (m)", "Vol réel (m³)", "Vol théo (m³)", "Reforages", "Ferraillage", "Ø NDC (mm)", "Lg NDC (m)", "Hors NDC", "Atelier"],
    [ONGLET_BETON]: ["Date", "N° BL", "Classe béton", "Volume (m³)", "Retour (m³)", "Éprouvette", "Slump (mm)", "Atelier"],
    [ONGLET_DEBLAIS]: ["Date", "Type de camion", "Nbr de tours", "Atelier"],
  };
  const enTetes = (onglet) => EN_TETES_ONGLETS[onglet] || EN_TETES_PIEUX[onglet];

  // ── Ateliers ─────────────────────────────────────────────────────
  // Plusieurs ateliers peuvent travailler le même jour sur un chantier :
  // chaque rapport est identifié par son atelier (le chef, + « #2 » si un
  // même chef gère deux ateliers). Un rapport refait ne remplace que les
  // lignes de SON atelier. Les lignes d'avant cette colonne (vides) sont
  // traitées comme l'atelier du rapport qui les remplace.
  function cleAtelier(s) {
    return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()
      .replace(/\s+/g, " ").trim().split(" ").sort().join(" ");
  }
  /**
   * Nom du PDF d'un rapport : un fichier par chantier, par jour ET par
   * atelier (deux ateliers le même jour ne s'écrasent plus).
   * ex : 2026-11-04_Rapport journalier_26FTS099_HUGO LAJUS.pdf
   *      2026-11-04_Rapport journalier_26FTS099_HUGO LAJUS ATELIER 2.pdf
   * Sans chef : ancien format (2026-11-04_Rapport journalier_26FTS099.pdf).
   */
  function nomFichierRapport(dateISO, codeDossier, atelier, activite) {
    // Rapport pieux : « Rapport journalier PIEUX » (le micropieux garde son nom d'avant)
    const titre = activite === "PIEUX" ? "Rapport journalier PIEUX" : "Rapport journalier";
    const base = `${dateISO}_${titre}_${String(codeDossier || "").trim().toUpperCase()}`;
    const a = String(atelier || "").trim().toUpperCase().replace(/\s*#\s*(\d+)$/, " ATELIER $1");
    return a ? `${base}_${a}.pdf` : `${base}.pdf`;
  }
  function colonneAtelier(onglet) { return enTetes(onglet).indexOf("Atelier"); }
  function lettreColonne(i) { return String.fromCharCode("A".charCodeAt(0) + i); }

  // En-têtes « N° machine » / « Atelier » ajoutés aux classeurs existants (un seul appel)
  async function assurerEntetesAtelier(spreadsheetId) {
    const data = Object.keys(EN_TETES_ONGLETS).map((onglet) => ({
      range: `${onglet}!${lettreColonne(colonneAtelier(onglet))}1`, values: [["Atelier"]],
    }));
    data.push({ range: `${ONGLET_MATERIEL}!E1`, values: [["N° machine"]] });
    data.push({ range: `${ONGLET_HORAIRES}!${lettreColonne(EN_TETES_ONGLETS[ONGLET_HORAIRES].indexOf("Personnel"))}1`, values: [["Personnel"]] });
    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ valueInputOption: "RAW", data }),
    });
  }

  /**
   * Retrofit : les classeurs de suivi créés avant l'ajout d'un onglet
   * (ex: "Personnel", ajouté après coup) ne l'ont pas. Écrire dedans
   * échoue alors silencieusement en pleine sauvegarde de rapport,
   * coupant tout ce qui suit (production, pieux). On vérifie donc à
   * chaque ouverture du classeur que les 4 onglets attendus existent,
   * et on crée ceux qui manquent avec leur en-tête.
   */
  async function assurerOngletsPresents(spreadsheetId) {
    const res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}?fields=sheets.properties.title`, {
      headers: authHeader(),
    });
    if (!res.ok) return; // best-effort : ne bloque pas le rapport si cette vérif échoue
    const data = await res.json();
    const titresExistants = new Set((data.sheets || []).map((s) => s.properties.title));

    const manquants = Object.keys(EN_TETES_ONGLETS).filter((onglet) => !titresExistants.has(onglet));
    if (manquants.length === 0) return;

    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: manquants.map((onglet) => ({ addSheet: { properties: { title: onglet } } })),
      }),
    });

    for (const onglet of manquants) {
      const entetes = EN_TETES_ONGLETS[onglet];
      const finCol = String.fromCharCode("A".charCodeAt(0) + entetes.length - 1);
      await ecrireValeurs(spreadsheetId, `${onglet}!A1:${finCol}1`, [entetes]);
    }
  }

  /** Onglets Px / Beton / Deblais : créés au premier rapport pieux du chantier */
  async function assurerOngletsPieux(spreadsheetId) {
    const res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}?fields=sheets.properties.title`, { headers: authHeader() });
    if (!res.ok) throw new Error(`Erreur lecture du classeur de suivi : ${res.status}`);
    const data = await res.json();
    const titres = new Set((data.sheets || []).map((s) => s.properties.title));
    const manquants = Object.keys(EN_TETES_PIEUX).filter((o) => !titres.has(o));
    if (!manquants.length) return;
    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ requests: manquants.map((o) => ({ addSheet: { properties: { title: o } } })) }),
    });
    for (const o of manquants) {
      const e = EN_TETES_PIEUX[o];
      await ecrireValeurs(spreadsheetId, `${o}!A1:${lettreColonne(e.length - 1)}1`, [e]);
    }
  }

  async function ecrireValeurs(spreadsheetId, range, values) {
    const res = await fetchAvecRetry(
      `${API_BASE}/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
      {
        method: "PUT",
        headers: { ...authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      }
    );
    if (!res.ok) throw new Error(`Erreur écriture Sheets : ${res.status}`);
    return res.json();
  }

  async function getSheetId(spreadsheetId, onglet) {
    const res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}?fields=sheets.properties`, {
      headers: authHeader(),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const sheet = (data.sheets || []).find((s) => s.properties.title === onglet);
    return sheet ? sheet.properties.sheetId : null;
  }

  /**
   * Supprime toutes les lignes d'un onglet dont la colonne Date (A)
   * correspond exactement à la date donnée. Utilisé pour qu'un rapport
   * refait le même jour (après correction d'une erreur) REMPLACE les
   * données déjà enregistrées plutôt que de s'y ajouter en double.
   */
  async function supprimerLignesDate(spreadsheetId, onglet, date, atelier) {
    const sheetId = await getSheetId(spreadsheetId, onglet);
    if (sheetId == null) return;

    const lignes = await lireOnglet(spreadsheetId, onglet);
    // atelier fourni : on ne supprime que les lignes de cet atelier (ou
    // sans atelier, enregistrées avant la colonne) ; sinon toute la date.
    const col = atelier !== undefined && enTetes(onglet) ? colonneAtelier(onglet) : -1;
    const cle = cleAtelier(atelier);
    const indices = [];
    lignes.forEach((l, idx) => {
      if (l[0] !== date) return;
      if (col >= 0 && l[col] && cleAtelier(l[col]) !== cle) return; // autre atelier : on garde
      indices.push(idx + 1); // +1 : la lecture démarre à la ligne 2 (index de grille 1)
    });
    if (indices.length === 0) return;

    // Suppression de bas en haut pour ne pas décaler les index restants
    indices.sort((a, b) => b - a);
    const requests = indices.map((rowIndex) => ({
      deleteDimension: {
        range: { sheetId, dimension: "ROWS", startIndex: rowIndex, endIndex: rowIndex + 1 },
      },
    }));

    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ requests }),
    });
  }

  async function ajouterLignes(spreadsheetId, onglet, values) {
    const res = await fetchAvecRetry(
      `${API_BASE}/${spreadsheetId}/values/${encodeURIComponent(onglet)}!A1:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        headers: { ...authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      }
    );
    if (!res.ok) throw new Error(`Erreur ajout de lignes Sheets : ${res.status}`);
    return res.json();
  }


  // Une date "31/08/2026" écrite normalement est auto-convertie par Sheets
  // en numéro de série (ex: 46268) et affichée comme un nombre brut tant que
  // la colonne n'a pas explicitement le format "Date". On force le texte
  // avec une apostrophe devant, exactement comme le ferait une saisie
  // manuelle dans Sheets avec Format > Texte brut.
  function forcerTexteDate(valeur) {
    return /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(valeur) ? `'${valeur}` : valeur;
  }

  /**
   * Enregistre les données d'un rapport journalier dans le suivi du chantier :
   * une ligne par machine (statut du jour), une ligne par personne présente,
   * une ligne de production du jour, et une ligne par numéro de pieu réalisé
   * (pour la détection de doublons sur les jours suivants).
   *
   * @param {Object} opts
   * @param {string} opts.chantierFolderId
   * @param {string} opts.chantierName
   * @param {string} opts.date            format JJ/MM/AAAA (affichage)
   * @param {Array<{nom:string, statut:string, ftsLoc:string}>} opts.machines
   * @param {Array<{nom:string, type:string, gd:boolean, heures?:string}>} [opts.personnel]  type: "FTS"|"Intérim"
   * @param {number} opts.nbPieux
   * @param {number} opts.longueurTotale
   * @param {string[]} [opts.numerosPieux]  numéros de pieu saisis ce jour
   */
  async function enregistrerDonneesRapport({ chantierFolderId, chantierName, date, machines, personnel, nbPieux, longueurTotale, numerosPieux, nomChef, horaires, trajets, pannes, arrets, atelier, activite, pieux }) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const at = atelier || nomChef || "";
    // Rapport PIEUX : sa production va dans Px / Beton / Deblais. Production et
    // Pieux restent réservés aux micropieux (résultats, cadence, doublons).
    const estPieux = activite === "PIEUX";
    if (estPieux) await assurerOngletsPieux(spreadsheetId);

    // Un rapport refait le même jour (après correction d'une erreur) doit
    // REMPLACER les données déjà enregistrées pour cette date ET cet
    // atelier, sans toucher à un autre atelier du même chantier ce jour-là.
    await assurerEntetesAtelier(spreadsheetId);
    await Promise.all([
      ONGLET_MATERIEL, ONGLET_PERSONNEL, ONGLET_HORAIRES, ONGLET_PANNES, ONGLET_ARRETS,
      ...(estPieux ? [ONGLET_PX, ONGLET_BETON, ONGLET_DEBLAIS] : [ONGLET_PRODUCTION, ONGLET_PIEUX]),
    ].map((onglet) => supprimerLignesDate(spreadsheetId, onglet, date, at)));

    if (machines && machines.length > 0) {
      const lignesMateriel = machines
        .filter((m) => m.nom)
        .map((m) => [forcerTexteDate(date), m.nom, m.statut || "", m.ftsLoc || "", m.numero || "", at]);
      if (lignesMateriel.length > 0) {
        await ajouterLignes(spreadsheetId, ONGLET_MATERIEL, lignesMateriel);
      }
    }

    if (personnel && personnel.length > 0) {
      const lignesPersonnel = personnel
        .filter((p) => p.nom)
        .map((p) => [forcerTexteDate(date), p.nom, p.type || "FTS", p.gd ? "GD" : "", p.heures || "", at]);
      if (lignesPersonnel.length > 0) {
        await ajouterLignes(spreadsheetId, ONGLET_PERSONNEL, lignesPersonnel);
      }
    }

    // Toujours une ligne de production, même à 0 pieu réalisé ce jour-là :
    // nécessaire pour un suivi journalier continu et une cadence moyenne
    // qui reflète aussi les jours sans production. Le nom du chef est
    // gardé ici pour pouvoir retrouver et nettoyer son archive PDF
    // personnelle (ADMINISTRATIF/{chef}/...) en cas de suppression du rapport.
    if (estPieux) {
      const p = pieux || {};
      const n = (v) => (v === "" || v == null ? "" : Number(v));
      const d = forcerTexteDate(date);
      if (p.px && p.px.length) {
        await ajouterLignes(spreadsheetId, ONGLET_PX, p.px.map((x) => [
          d, `'${x.rep}`, p.type || "", n(x.phi), n(x.lg), n(x.vol), n(x.theo), x.r || 0, x.fer || "", n(x.phiNdc), n(x.lgNdc), x.horsNdc ? "OUI" : "", at,
        ]));
      }
      if (p.bl && p.bl.length) {
        await ajouterLignes(spreadsheetId, ONGLET_BETON, p.bl.map((b) => [d, b.num ? `'${b.num}` : "", b.classe || "", n(b.vol), n(b.retour), b.eprouvette ? "OUI" : "NON", n(b.slump), at]));
      }
      if (p.dz && p.dz.length) {
        await ajouterLignes(spreadsheetId, ONGLET_DEBLAIS, p.dz.map((z) => [d, z.camion || "", n(z.tours), at]));
      }
    } else {
      const moyenne = nbPieux > 0 ? longueurTotale / nbPieux : 0;
      await ajouterLignes(spreadsheetId, ONGLET_PRODUCTION, [
        [forcerTexteDate(date), nbPieux, longueurTotale.toFixed(2), moyenne.toFixed(2), nomChef || "", at],
      ]);
    }

    if (!estPieux && numerosPieux && numerosPieux.length > 0) {
      await ajouterLignes(spreadsheetId, ONGLET_PIEUX, numerosPieux.map((n) => [forcerTexteDate(date), n, at]));
    }

    // Durées en heures décimales (1 h 30 → 1.5) pour pouvoir les additionner
    // dans le Sheet ; heures saisies gardées en texte (« 06:15 », pas une date).
    const enHeures = (min) => (min == null ? "" : Math.round((min / 60) * 100) / 100);
    const texte = (v) => (v ? `'${v}` : "");
    // Heure de route : une ligne par personne et par jour (18/11/2026). Un rapport
    // resté dans la boîte d'envoi depuis avant n'a qu'un trajet sans personnel.
    const lesTrajets = trajets || (horaires ? [{ qui: [], ...horaires }] : []);
    const vide = (s) => !s || (!s.depart && !s.arrivee);
    const lignesRoute = [];
    lesTrajets.forEach((tr) => {
      if (vide(tr.aller) && vide(tr.retour)) return;
      const a = vide(tr.aller) ? {} : tr.aller, r = vide(tr.retour) ? {} : tr.retour;
      (tr.qui && tr.qui.length ? tr.qui : [""]).forEach((nom) => lignesRoute.push([
        forcerTexteDate(date),
        a.lieu || "", texte(a.depart), texte(a.arrivee), enHeures(a.route),
        texte(r.depart), r.lieu || "", texte(r.arrivee), enHeures(r.route), at, nom,
      ]));
    });
    if (lignesRoute.length) await ajouterLignes(spreadsheetId, ONGLET_HORAIRES, lignesRoute);
    if (pannes && pannes.length > 0) {
      await ajouterLignes(spreadsheetId, ONGLET_PANNES,
        pannes.map((p) => [forcerTexteDate(date), p.machine || "", enHeures(p.minutes), p.obs || "", at]));
    }
    if (arrets && arrets.length > 0) {
      await ajouterLignes(spreadsheetId, ONGLET_ARRETS,
        arrets.map((a) => [forcerTexteDate(date), a.motif || "", enHeures(a.minutes), a.obs || "", at]));
    }

    return spreadsheetId;
  }

  /**
   * Vérifie si des numéros de pieu ont déjà été enregistrés un AUTRE jour
   * sur ce chantier (ex: le chef ressaisit par erreur le même numéro que
   * la veille). Retourne la liste des conflits trouvés.
   *
   * @param {string} chantierFolderId
   * @param {string} chantierName
   * @param {string[]} numerosPieux   numéros saisis aujourd'hui (non vides)
   * @param {string} dateDuJour       date du jour en cours, format JJ/MM/AAAA
   * @returns {Promise<Array<{numero:string, date:string}>>}
   */
  async function verifierPieuxDejaRealises(chantierFolderId, chantierName, numerosPieux, dateDuJour, atelier) {
    if (!numerosPieux || numerosPieux.length === 0) return [];

    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const lignes = await lireOnglet(spreadsheetId, ONGLET_PIEUX);

    const conflits = [];
    numerosPieux.forEach((numero) => {
      const normalise = String(numero).trim().toUpperCase();
      if (!normalise) return;
      // Conflit : même numéro un autre jour, ou le même jour par un AUTRE
      // atelier (deux ateliers sur le chantier qui se marchent dessus).
      const cle = cleAtelier(atelier);
      const trouve = lignes.find((l) => {
        if (String(l[1] || "").trim().toUpperCase() !== normalise) return false;
        if (l[0] !== dateDuJour) return true;
        return atelier !== undefined && !!l[2] && cleAtelier(l[2]) !== cle;
      });
      if (trouve) {
        conflits.push({ numero, date: trouve[0], atelier: trouve[0] === dateDuJour ? trouve[2] : "" });
      }
    });
    return conflits;
  }

  /**
   * Passages déjà enregistrés des pieux (onglet Px) : pour reprendre le
   * volume et les reforages d'un pieu foré un autre jour (antériorité).
   * @returns {Promise<Array<{date, rep, vol, r, lg, phi, atelier}>>} [] si l'onglet n'existe pas encore
   */
  /**
   * Lignes de l'onglet Materiel (rapport journalier : reprise du matériel
   * du dernier rapport). Ne crée JAMAIS le classeur : null s'il n'existe pas.
   */
  /** Lignes de l'onglet Personnel, sans jamais créer le classeur (null s'il n'existe pas). */
  async function lirePersonnelSansCreer(chantierFolderId, chantierName) {
    const nomClasseur = `Suivi ${chantierName}`;
    const q = encodeURIComponent(
      `name = '${nomClasseur.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.spreadsheet' and '${chantierFolderId}' in parents and trashed = false`
    );
    const resFind = await fetchAvecRetry(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id)&spaces=drive`, { headers: authHeader() });
    if (!resFind.ok) throw new Error(`Erreur recherche classeur suivi : ${resFind.status}`);
    const f = ((await resFind.json()).files || [])[0];
    if (!f) return null;
    const res = await fetchAvecRetry(`${API_BASE}/${f.id}/values/${encodeURIComponent(ONGLET_PERSONNEL)}!A2:F`, { headers: authHeader() });
    if (!res.ok) throw new Error(`Erreur lecture Sheets : ${res.status}`);
    const txt = (v) => String(v == null ? "" : v).replace(/^'/, "").trim();
    return ((await res.json()).values || []).map((l) => ({
      date: txt(l[0]), nom: txt(l[1]), type: txt(l[2]), gd: txt(l[3]), heures: txt(l[4]), atelier: txt(l[5]),
    }));
  }

  async function lireMaterielSansCreer(chantierFolderId, chantierName) {
    const nomClasseur = `Suivi ${chantierName}`;
    const q = encodeURIComponent(
      `name = '${nomClasseur.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.spreadsheet' and '${chantierFolderId}' in parents and trashed = false`
    );
    const resFind = await fetchAvecRetry(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id)&spaces=drive`, { headers: authHeader() });
    if (!resFind.ok) throw new Error(`Erreur recherche classeur suivi : ${resFind.status}`);
    const f = ((await resFind.json()).files || [])[0];
    if (!f) return null;
    const res = await fetchAvecRetry(`${API_BASE}/${f.id}/values/${encodeURIComponent(ONGLET_MATERIEL)}!A2:F`, { headers: authHeader() });
    if (!res.ok) throw new Error(`Erreur lecture Sheets : ${res.status}`);
    const txt = (v) => String(v == null ? "" : v).replace(/^'/, "").trim();
    return ((await res.json()).values || []).map((l) => ({
      date: txt(l[0]), nom: txt(l[1]), statut: txt(l[2]), ftsLoc: txt(l[3]).toUpperCase(), numero: txt(l[4]), atelier: txt(l[5]),
    }));
  }

  async function lirePassagesPx(chantierFolderId, chantierName) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values/${encodeURIComponent(ONGLET_PX)}!A2:M`, { headers: authHeader() });
    if (res.status === 400) return []; // pas encore d'onglet Px
    if (!res.ok) throw new Error(`Erreur lecture Sheets : ${res.status}`);
    const data = await res.json();
    const num = (v) => { const x = parseFloat(String(v == null ? "" : v).replace(",", ".")); return Number.isFinite(x) ? x : 0; };
    return (data.values || []).filter((l) => l[1]).map((l) => ({
      date: String(l[0] || "").replace(/^'/, ""), rep: String(l[1]).replace(/^'/, "").trim(),
      phi: num(l[3]), lg: num(l[4]), vol: num(l[5]), r: num(l[7]), atelier: l[12] || "",
    }));
  }

  /**
   * Lit toutes les lignes d'un onglet (hors en-tête) pour affichage dans
   * l'écran "Suivi chantier" côté conducteur.
   */
  async function lireOnglet(spreadsheetId, onglet) {
    const res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values/${encodeURIComponent(onglet)}!A2:Z`, {
      headers: authHeader(),
    });
    if (!res.ok) throw new Error(`Erreur lecture Sheets : ${res.status}`);
    const data = await res.json();
    return data.values || [];
  }

  async function lireSuiviComplet(chantierFolderId, chantierName) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const [materiel, production] = await Promise.all([
      lireOnglet(spreadsheetId, ONGLET_MATERIEL),
      lireOnglet(spreadsheetId, ONGLET_PRODUCTION),
    ]);
    return {
      spreadsheetId,
      materiel: materiel.map((r) => ({ date: r[0], machine: r[1], statut: r[2], ftsLoc: r[3] })),
      production: production.map((r) => ({
        date: r[0],
        nbPieux: Number(r[1]) || 0,
        longueurTotale: parseFloat(r[2]) || 0,
        longueurMoyenne: parseFloat(r[3]) || 0,
        nomChef: r[4] || "",
        atelier: r[5] || "",
      })),
    };
  }

  /**
   * Tout le suivi d'un chantier pour la page Détail chantier, en une seule
   * lecture groupée : Matériel, Production, Personnel, Pannes, Arrêts
   * (lignes brutes, dans l'ordre des colonnes des onglets).
   */
  async function lireSuiviDetail(chantierFolderId, chantierName, avecPx) {
    // avecPx : chantier avec l'activité Pieux → onglet Px lu aussi (10/12/2026)
    const onglets = [ONGLET_MATERIEL, ONGLET_PRODUCTION, ONGLET_PERSONNEL, ONGLET_PANNES, ONGLET_ARRETS, ...(avecPx ? [ONGLET_PX, ONGLET_BETON] : [])];
    const ranges = onglets.map((o) => "ranges=" + encodeURIComponent(`${o}!A2:Z`)).join("&");
    // Identifiant mémorisé (Vue d'ensemble déjà ouverte) : lecture directe,
    // sans recherche Drive ni vérification des onglets.
    let spreadsheetId = idSuiviMemorise(chantierFolderId);
    let res = null;
    if (spreadsheetId) {
      res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values:batchGet?${ranges}`, { headers: authHeader() });
      if (res.status === 404 || res.status === 403) res = null;
    }
    if (!res) {
      spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
      memoriserIdSuivi(chantierFolderId, spreadsheetId);
      res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values:batchGet?${ranges}`, { headers: authHeader() });
    }
    let v;
    if (res.ok) {
      v = ((await res.json()).valueRanges || []).map((r) => r.values || []);
    } else {
      v = await Promise.all(onglets.map((o) => lireOnglet(spreadsheetId, o).catch(() => [])));
    }
    return { spreadsheetId, materiel: v[0] || [], production: v[1] || [], personnel: v[2] || [], pannes: v[3] || [], arrets: v[4] || [], px: v[5] || [], beton: v[6] || [] };
  }

  /**
   * Onglet Px (rapport pieux) → lignes au format de l'onglet Production
   * [Date, Nb pieux, Longueur totale, Longueur moyenne, Chef, Atelier], une par
   * date et atelier (10/12/2026). Un pieu repris un autre jour (reforage) n'est
   * compté qu'une fois, le jour où il apparaît pour la première fois ; ses mètres
   * forés comptent chaque jour où il est foré.
   */
  function productionDepuisPx(px) {
    const num = (v) => { const n = parseFloat(String(v == null ? "" : v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : 0; };
    const lignes = (px || []).filter((r) => r && parseDateFR(r[0]) && String(r[1] || "").trim())
      .map((r, i) => ({ r, i, d: parseDateFR(r[0]) })).sort((a, b) => a.d - b.d || a.i - b.i);
    const vus = new Set(), parJour = new Map();
    lignes.forEach(({ r }) => {
      const at = String(r[12] || "").trim();
      const k = r[0] + "|" + at;
      const g = parJour.get(k) || { date: r[0], at, nb: 0, ml: 0 };
      const rep = String(r[1]).toUpperCase().replace(/\s+/g, "");
      if (!vus.has(rep)) { vus.add(rep); g.nb++; }
      g.ml += num(r[4]);
      parJour.set(k, g);
    });
    return [...parJour.values()].map((g) => {
      const ml = Math.round(g.ml * 100) / 100;
      return [g.date, g.nb, ml, g.nb ? Math.round((ml / g.nb) * 100) / 100 : 0, g.at, g.at];
    });
  }

  /**
   * Résumé condensé d'un chantier pour affichage sur une vignette :
   * la première machine du rapport le plus récent (avec son statut),
   * et le total de micropieux réalisés depuis le début du chantier.
   * Beaucoup plus léger que lireSuiviComplet pour un simple aperçu.
   */
  async function resumeChantier(chantierFolderId, chantierName) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const [materiel, production] = await Promise.all([
      lireOnglet(spreadsheetId, ONGLET_MATERIEL),
      lireOnglet(spreadsheetId, ONGLET_PRODUCTION),
    ]);
    return calculerResume(materiel, production);
  }

  /**
   * Même calcul que resumeChantier, à partir de lignes déjà lues (utilisé
   * par la Supervision, qui lit tous les chantiers d'un coup).
   */
  function calculerResume(materiel, production) {

    // Date la plus récente présente dans l'onglet Matériel, et date la
    // plus ancienne tous onglets confondus (= date du premier rapport
    // journalier réellement soumis pour ce chantier, utilisée pour "jours
    // depuis le premier jour de chantier" — pas la date de création du
    // dossier Drive, qui peut être bien antérieure au démarrage réel).
    let derniereDate = null;
    materiel.forEach((r) => {
      const d = parseDateFR(r[0]);
      if (d && (!derniereDate || d > derniereDate)) derniereDate = d;
    });
    const derniereDateStr = derniereDate
      ? `${String(derniereDate.getDate()).padStart(2, "0")}/${String(derniereDate.getMonth() + 1).padStart(2, "0")}/${derniereDate.getFullYear()}`
      : null;

    let premierJour = null;
    [...materiel, ...production].forEach((r) => {
      const d = parseDateFR(r[0]);
      if (d && (!premierJour || d < premierJour)) premierJour = d;
    });

    const lignesDuJour = derniereDateStr
      ? materiel.filter((r) => r[0] === derniereDateStr)
      : [];

    // Les foreuses sont les seules machines qui comptent vraiment pour
    // la vignette. Une machine est une foreuse si le Parc matériel la range
    // en « FOREUSES MICROPIEUX » ou « PIEUX (PTC) » (23/11/2026 : avant, une
    // liste de mots-clés prenait aussi la MA12 / PH15, qui sont la centrale
    // d'injection). Machine absente du parc (location, ancien nom) : mots-clés
    // des modèles de foreuses seulement. Pas de foreuse ce jour-là : rien.
    const CATEGORIES_FOREUSE = ["FOREUSES MICROPIEUX", "PIEUX (PTC)"];
    const MOTS_CLES_FOREUSE = ["FUTURO", "COMACCHIO", "COMMACCHIO", "GEO 205", "BERETTA", "T41", "T46", "MC6", "MC8", "MC15", "CASAGRANDE", "SOILMEC", "IMT", "DCH", "EGT", "MD1500", "TESCAR", "MECBO", "LLAMADA", "P105"];
    const PARC = (typeof window !== "undefined" && window.FTSParc) || null;
    const estForeuse = (nomMachine) => {
      const n = String(nomMachine || "").trim();
      if (!n) return false;
      if (PARC) {
        let m = PARC.parNom(n) || PARC.parNumero(n);
        if (!m && PARC.resoudreAncienNom) m = PARC.resoudreAncienNom(n, "")[0] || null;
        if (m) return PARC.estForeuse ? PARC.estForeuse(m) : CATEGORIES_FOREUSE.includes(m.categorie);
      }
      const u = n.toUpperCase();
      return MOTS_CLES_FOREUSE.some((mot) => u.includes(mot));
    };
    const premiereLigne = lignesDuJour.find((r) => estForeuse(r[1])) || null;

    const totalMicropieux = production.reduce((sum, r) => sum + (Number(r[1]) || 0), 0);

    // "Jours de chantier" = nombre de jours où un rapport a réellement été
    // soumis (une ligne Production par jour de rapport, jamais dupliquée
    // vu qu'une resoumission du même jour remplace la ligne). PAS un
    // décompte calendaire depuis le premier rapport : si un chef est
    // envoyé sur un autre chantier entre-temps, l'étude est en stand-by
    // et ces jours de pause ne doivent pas compter.
    const joursRapportesSet = new Set();
    production.forEach((r) => { if (r[0]) joursRapportesSet.add(r[0]); });
    const joursRapportes = joursRapportesSet.size;

    return {
      derniereMachine: premiereLigne ? { nom: premiereLigne[1], statut: premiereLigne[2], date: premiereLigne[0] } : null,
      totalMicropieux,
      premierJour,
      joursRapportes,
    };
  }

  /**
   * Lecture groupée pour la Supervision : TOUS les chantiers actifs en un
   * minimum de requêtes, en lecture seule (ne crée ni classeur ni onglet).
   *   - 1 requête Drive pour retrouver tous les classeurs "Suivi ..." ;
   *   - 1 requête Sheets (batchGet) par chantier pour Materiel +
   *     Production + Personnel ensemble.
   * Avant : ~8 requêtes par chantier, lancées toutes en même temps, d'où
   * les erreurs 429 de Google et les longues attentes.
   *
   * @param {Array<{id:string, name:string}>} chantiers
   * @returns {Promise<Array<{id, spreadsheetId, materiel, production, personnel}>>}
   */
  /**
   * Mémo local des identifiants des classeurs "Suivi" (par compte Google),
   * pour éviter la recherche Drive sur tout le compte à chaque ouverture.
   * Utilisé en LECTURE seulement (Supervision, Détail, Pointages) : le
   * rapport journalier garde sa recherche par nom avant d'écrire.
   * Revalidé par une vraie recherche au moins toutes les 24 h, et dès
   * qu'un chantier inconnu apparaît ou qu'un identifiant ne répond plus.
   */
  const CLE_MEMO_SUIVI = "fts_ids_suivi";
  const MEMO_DUREE = 24 * 3600 * 1000;
  const compteActuel = () => (window.FTSAuth && FTSAuth.emailMemorise && FTSAuth.emailMemorise()) || "";
  function lireMemoSuivi() {
    try {
      const m = JSON.parse(localStorage.getItem(CLE_MEMO_SUIVI) || "null");
      if (m && m.compte === compteActuel() && Date.now() - (m.date || 0) < MEMO_DUREE) return m;
    } catch (e) {}
    return { compte: compteActuel(), date: 0, ids: {} };
  }
  function ecrireMemoSuivi(m) {
    try { localStorage.setItem(CLE_MEMO_SUIVI, JSON.stringify(m)); } catch (e) {}
  }
  /** id mémorisé du classeur Suivi d'un chantier (null = pas de classeur, undefined = inconnu) */
  function idSuiviMemorise(chantierId) {
    const m = lireMemoSuivi();
    return Object.prototype.hasOwnProperty.call(m.ids, chantierId) ? m.ids[chantierId] : undefined;
  }
  function memoriserIdSuivi(chantierId, spreadsheetId) {
    const m = lireMemoSuivi();
    if (!m.date) m.date = Date.now();
    m.ids[chantierId] = spreadsheetId || null;
    ecrireMemoSuivi(m);
  }

  async function rechercherTousLesSuivis() {
    const parDossier = {};
    let pageToken = "";
    do {
      const q = encodeURIComponent("name contains 'Suivi ' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
      const res = await fetchAvecRetry(
        `${DRIVE_API_BASE}/files?q=${q}&fields=nextPageToken,files(id,name,parents)&pageSize=1000&spaces=drive&includeItemsFromAllDrives=true&supportsAllDrives=true${pageToken ? "&pageToken=" + pageToken : ""}`,
        { headers: authHeader() }
      );
      if (!res.ok) throw new Error(`Erreur recherche des classeurs de suivi : ${res.status}`);
      const data = await res.json();
      (data.files || []).forEach((f) => (f.parents || []).forEach((p) => {
        (parDossier[p] = parDossier[p] || []).push(f);
      }));
      pageToken = data.nextPageToken || "";
    } while (pageToken);
    return parDossier;
  }

  async function chargerDonneesSupervision(chantiers) {
    // 1) Identifiants des classeurs : mémo local si tous les chantiers y
    //    sont, sinon UNE recherche Drive (et le mémo est mis à jour).
    let memo = lireMemoSuivi();
    const connu = (c) => Object.prototype.hasOwnProperty.call(memo.ids, c.id);
    async function rafraichirMemo() {
      const parDossier = await rechercherTousLesSuivis();
      const ids = {};
      chantiers.forEach((c) => {
        const candidats = parDossier[c.id] || [];
        const f = candidats.find((x) => x.name === `Suivi ${c.name}`) || candidats[0];
        ids[c.id] = f ? f.id : null;
      });
      memo = { compte: compteActuel(), date: Date.now(), ids: { ...memo.ids, ...ids } };
      ecrireMemoSuivi(memo);
    }
    let rechercheFaite = false;
    if (!memo.date || !chantiers.every(connu)) { await rafraichirMemo(); rechercheFaite = true; }

    // 2) Lecture des 3 onglets utiles, 8 chantiers à la fois maximum
    //    (fetchAvecRetry absorbe les 429 éventuels).
    const ONGLETS = [ONGLET_MATERIEL, ONGLET_PRODUCTION, ONGLET_PERSONNEL];
    // Chantier avec l'activité Pieux : l'onglet Px est lu aussi (10/12/2026)
    const avecPx = (c) => !!(c.meta && window.FTSDrive && FTSDrive.techniquesChantier && FTSDrive.techniquesChantier(c.meta).includes("Pieux"));
    async function lireChantier(c) {
      const id = memo.ids[c.id];
      const vide = { id: c.id, spreadsheetId: null, materiel: [], production: [], personnel: [], px: [] };
      if (!id) return vide;
      const px = avecPx(c);
      const ranges = (px ? [...ONGLETS, ONGLET_PX] : ONGLETS).map((o) => "ranges=" + encodeURIComponent(`${o}!A2:Z`)).join("&");
      const res = await fetchAvecRetry(`${API_BASE}/${id}/values:batchGet?${ranges}`, { headers: authHeader() });
      if (res.ok) {
        const data = await res.json();
        const v = (data.valueRanges || []).map((r) => r.values || []);
        return { ...vide, spreadsheetId: id, materiel: v[0] || [], production: v[1] || [], personnel: v[2] || [], px: v[3] || [] };
      }
      // Classeur supprimé / plus partagé : l'identifiant mémorisé est périmé
      if (res.status === 404 || res.status === 403) return { ...vide, perime: true };
      // Un ancien classeur sans l'un des onglets fait échouer tout le
      // batchGet : on relit alors onglet par onglet, sans bloquer.
      const [materiel, production, personnel, pxL] = await Promise.all((px ? [...ONGLETS, ONGLET_PX] : ONGLETS).map((o) => lireOnglet(id, o).catch(() => [])));
      return { ...vide, spreadsheetId: id, materiel, production, personnel, px: pxL || [] };
    }

    async function lireTous(liste) {
      const resultats = new Array(liste.length);
      let suivant = 0;
      async function ouvrier() {
        while (suivant < liste.length) {
          const i = suivant++;
          try {
            resultats[i] = await lireChantier(liste[i]);
          } catch (e) {
            console.warn(`Supervision : lecture impossible pour "${liste[i].name}"`, e);
            resultats[i] = { id: liste[i].id, spreadsheetId: null, materiel: [], production: [], personnel: [], erreur: true };
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(8, liste.length) }, ouvrier));
      return resultats;
    }

    const resultats = await lireTous(chantiers);
    // Identifiants périmés : une seule nouvelle recherche, puis relecture
    const perimes = chantiers.filter((c, i) => resultats[i] && resultats[i].perime);
    if (perimes.length && !rechercheFaite) {
      await rafraichirMemo();
      const relus = await lireTous(perimes);
      perimes.forEach((c, k) => { resultats[chantiers.indexOf(c)] = relus[k]; });
    }
    resultats.forEach((r) => { if (r) delete r.perime; });
    return resultats;
  }

  /**
   * Pannes + Arrêts de plusieurs classeurs (Statistiques), une requête par
   * classeur, 8 à la fois. Un ancien classeur sans ces onglets → listes vides.
   * @param {Array<{id:string, spreadsheetId:string}>} liste
   * @returns {Promise<Object<string,{pannes:Array, arrets:Array}>>} par id de chantier
   */
  async function lirePannesArrets(liste) {
    const out = {};
    const aLire = liste.filter((x) => x && x.spreadsheetId);
    const ranges = [ONGLET_PANNES, ONGLET_ARRETS].map((o) => "ranges=" + encodeURIComponent(`${o}!A2:Z`)).join("&");
    let suivant = 0;
    async function ouvrier() {
      while (suivant < aLire.length) {
        const x = aLire[suivant++];
        try {
          const res = await fetchAvecRetry(`${API_BASE}/${x.spreadsheetId}/values:batchGet?${ranges}`, { headers: authHeader() });
          if (res.ok) {
            const v = ((await res.json()).valueRanges || []).map((r) => r.values || []);
            out[x.id] = { pannes: v[0] || [], arrets: v[1] || [] };
          } else {
            const [pannes, arrets] = await Promise.all([ONGLET_PANNES, ONGLET_ARRETS].map((o) => lireOnglet(x.spreadsheetId, o).catch(() => [])));
            out[x.id] = { pannes, arrets };
          }
        } catch (e) {
          out[x.id] = { pannes: [], arrets: [] };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, aLire.length) }, ouvrier));
    return out;
  }

  /**
   * Stock de fin de mois d'un chantier (onglet Stock du suivi).
   * Un nouvel envoi pour le même mois REMPLACE le précédent (correction).
   * @param {string} mois  "MM/AAAA"
   * @param {Array<{article, diametre, longueur, quantite}>} lignes
   */
  async function enregistrerStock(chantierFolderId, chantierName, { mois, dateComptage, lignes, comptePar, remarque }) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const existantes = await lireOnglet(spreadsheetId, ONGLET_STOCK).catch(() => []);
    const aSupprimer = existantes.map((r, i) => (String(r[0] || "").replace(/^'/, "") === mois ? i + 2 : null)).filter(Boolean).sort((a, b) => b - a);
    if (aSupprimer.length) {
      const sheetId = await getSheetId(spreadsheetId, ONGLET_STOCK);
      if (sheetId != null) {
        await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
          method: "POST",
          headers: { ...authHeader(), "Content-Type": "application/json" },
          body: JSON.stringify({ requests: aSupprimer.map((row) => ({ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: row - 1, endIndex: row } } })) }),
        });
      }
    }
    const maintenant = new Date();
    const le = `${String(maintenant.getDate()).padStart(2, "0")}/${String(maintenant.getMonth() + 1).padStart(2, "0")}/${maintenant.getFullYear()} ${String(maintenant.getHours()).padStart(2, "0")}:${String(maintenant.getMinutes()).padStart(2, "0")}`;
    const valeurs = lignes.map((l) => [`'${mois}`, forcerTexteDate(dateComptage), l.article, l.diametre ? `'${l.diametre}` : "", l.longueur || "", Number(l.quantite) || 0, comptePar || "", remarque || "", `'${le}`]);
    if (valeurs.length) await ajouterLignes(spreadsheetId, ONGLET_STOCK, valeurs);
    return spreadsheetId;
  }

  /** Lignes du stock déjà enregistré pour ce mois (null si aucun). */
  async function lireStock(chantierFolderId, chantierName, mois) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const rows = await lireOnglet(spreadsheetId, ONGLET_STOCK).catch(() => []);
    const du = rows.filter((r) => String(r[0] || "").replace(/^'/, "") === mois);
    if (!du.length) return null;
    return {
      dateComptage: du[0][1] || "", comptePar: du[0][6] || "", remarque: du[0][7] || "", enregistreLe: String(du[0][8] || "").replace(/^'/, ""),
      lignes: du.map((r) => ({ article: r[2] || "", diametre: String(r[3] || "").replace(/^'/, ""), longueur: r[4] || "", quantite: Number(String(r[5] || "0").replace(",", ".")) || 0 })),
    };
  }

  function parseDateFR(s) {
    const [j, m, a] = (s || "").split("/");
    // new Date(année, mois, jour) avec des nombres est TOUJOURS interprété
    // en heure locale (contrairement à new Date("AAAA-MM-JJ"), qui est
    // interprété en UTC) — nécessaire pour rester cohérent avec dateDebut/
    // dateFin ci-dessous, construits eux aussi en heure locale.
    return j && m && a ? new Date(Number(a), Number(m) - 1, Number(j)) : null;
  }

  /**
   * Agrège les lignes Matériel ou Personnel de TOUS les chantiers actifs,
   * sur une période donnée. C'est ce qui alimente les onglets Pointage
   * Matériel / Pointage Personnel côté conducteur — une simple lecture
   * des Sheets déjà accessibles, plutôt qu'un agenda séparé par compte.
   *
   * @param {"Materiel"|"Personnel"} onglet
   * @param {string} dateDebutISO  format AAAA-MM-JJ
   * @param {string} dateFinISO    format AAAA-MM-JJ
   * @returns {Promise<Array<{chantierName, chantierFolderId, spreadsheetId, sheetRow, cols}>>}
   */
  async function listerPointageToutesChantiers(onglet, dateDebutISO, dateFinISO) {
    if (!window.FTSDrive) throw new Error("Module Drive non chargé.");
    const chantiers = await FTSDrive.listChantiers();
    const dateDebut = new Date(`${dateDebutISO}T00:00:00`);
    const dateFin = new Date(`${dateFinISO}T23:59:59`);

    const parChantier = await Promise.all(
      chantiers.map(async (c) => {
        try {
          const spreadsheetId = await getOuCreerClasseurSuivi(c.id, c.name);
          const lignes = await lireOnglet(spreadsheetId, onglet);
          return lignes
            .map((r, idx) => ({
              chantierName: c.name,
              chantierFolderId: c.id,
              spreadsheetId,
              sheetRow: idx + 2, // +2 : ligne 1 = en-tête, lireOnglet démarre à la ligne 2
              cols: r,
            }))
            .filter((entry) => {
              const d = parseDateFR(entry.cols[0]);
              return d && d >= dateDebut && d <= dateFin;
            });
        } catch (e) {
          console.warn(`Erreur lecture pointage pour "${c.name}" :`, e);
          return [];
        }
      })
    );

    return parChantier.flat().sort((a, b) => (parseDateFR(b.cols[0]) || 0) - (parseDateFR(a.cols[0]) || 0));
  }

  /**
   * Remplace le contenu d'une ligne de pointage (correction d'une erreur
   * de saisie). `valeurs` doit contenir toutes les colonnes de l'onglet,
   * dans l'ordre (ex: [date, machine, statut, ftsLoc]).
   */
  async function modifierLignePointage(spreadsheetId, onglet, sheetRow, valeurs) {
    const valeursTexte = [forcerTexteDate(valeurs[0]), ...valeurs.slice(1)];
    const finCol = String.fromCharCode("A".charCodeAt(0) + valeursTexte.length - 1);
    await ecrireValeurs(spreadsheetId, `${onglet}!A${sheetRow}:${finCol}${sheetRow}`, [valeursTexte]);
  }

  /**
   * Supprime une ligne de pointage saisie par erreur.
   */
  async function supprimerLignePointage(spreadsheetId, onglet, sheetRow) {
    const sheetId = await getSheetId(spreadsheetId, onglet);
    if (sheetId == null) return;
    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: [{
          deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: sheetRow - 1, endIndex: sheetRow } },
        }],
      }),
    });
  }

  /**
   * Ajoute une ligne de pointage saisie manuellement par le conducteur
   * (ex: le chef a oublié de pointer une machine ou une personne).
   *
   * @param {string} chantierFolderId
   * @param {string} chantierName
   * @param {"Materiel"|"Personnel"} onglet
   * @param {Array} valeurs  colonnes dans l'ordre de l'onglet, ex: [date, machine, statut, ftsLoc]
   */
  async function ajouterLignePointage(chantierFolderId, chantierName, onglet, valeurs) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const valeursTexte = [forcerTexteDate(valeurs[0]), ...valeurs.slice(1)];
    await ajouterLignes(spreadsheetId, onglet, [valeursTexte]);
    return spreadsheetId;
  }

  const NOM_CLASSEUR_HISTORIQUE = "Historique Chantiers FTS";
  const ONGLET_HISTORIQUE = "Historique";
  const EN_TETE_HISTORIQUE = [
    "Date clôture", "N° affaire", "Nom chantier", "Type",
    "Jours de rapport", "Volume total (micropieux)", "Durée prévue (j)",
    "Montant vendu (€)", "Heures personnel cumulées",
  ];

  /**
   * Classeur "Historique Chantiers FTS", rangé dans ADMINISTRATIF — donc
   * HORS de tout dossier chantier. Objectif : si un chantier terminé est
   * un jour archivé ou supprimé du Drive, ses chiffres de clôture restent
   * consultables ici indéfiniment.
   */
  async function getOuCreerClasseurHistorique() {
    if (!window.FTSDrive) throw new Error("Module Drive non chargé.");
    const administratifId = await FTSDrive.getRootFolder("ADMINISTRATIF");

    const q = encodeURIComponent(
      `name='${NOM_CLASSEUR_HISTORIQUE.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.spreadsheet' and '${administratifId}' in parents and trashed=false`
    );
    const resFind = await fetchAvecRetry(
      `${DRIVE_API_BASE}/files?q=${q}&fields=files(id)&includeItemsFromAllDrives=true&supportsAllDrives=true`,
      { headers: authHeader() }
    );
    if (!resFind.ok) throw new Error(`Erreur recherche classeur historique : ${resFind.status}`);
    const dataFind = await resFind.json();
    if (dataFind.files && dataFind.files.length > 0) return dataFind.files[0].id;

    const resCreate = await fetchAvecRetry(API_BASE, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: { title: NOM_CLASSEUR_HISTORIQUE },
        sheets: [{ properties: { title: ONGLET_HISTORIQUE } }],
      }),
    });
    if (!resCreate.ok) {
      const err = await resCreate.json().catch(() => ({}));
      throw new Error(`Erreur création classeur historique : ${err.error?.message || resCreate.status}`);
    }
    const created = await resCreate.json();
    const spreadsheetId = created.spreadsheetId;

    await fetchAvecRetry(`${DRIVE_API_BASE}/files/${spreadsheetId}?addParents=${administratifId}&removeParents=root&fields=id,parents`, {
      method: "PATCH",
      headers: authHeader(),
    });
    await ecrireValeurs(spreadsheetId, `${ONGLET_HISTORIQUE}!A1:I1`, [EN_TETE_HISTORIQUE]);
    return spreadsheetId;
  }

  /**
   * Marque un chantier comme terminé : enregistre un instantané de ses
   * chiffres dans le classeur Historique (qui survivra même si le dossier
   * chantier est un jour archivé/supprimé), puis pose le statut sur le
   * dossier chantier lui-même.
   */
  async function cloturerChantier(chantierFolderId, chantierName) {
    const [resume, meta] = await Promise.all([
      resumeChantier(chantierFolderId, chantierName),
      FTSDrive.getMetadonneesChantier(chantierFolderId),
    ]);

    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    const personnel = await lireOnglet(spreadsheetId, ONGLET_PERSONNEL);
    const totalHeures = personnel.reduce((s, r) => s + (parseFloat((r[4] || "").replace(",", ".")) || 0), 0);

    const spaceIdx = chantierName.search(/\s/);
    const code = spaceIdx > 0 ? chantierName.slice(0, spaceIdx) : chantierName;
    const nom = spaceIdx > 0 ? chantierName.slice(spaceIdx + 1) : "";

    const aujourdhui = new Date();
    const dateClotureAffichage = `${String(aujourdhui.getDate()).padStart(2, "0")}/${String(aujourdhui.getMonth() + 1).padStart(2, "0")}/${aujourdhui.getFullYear()}`;

    const histSpreadsheetId = await getOuCreerClasseurHistorique();
    await ajouterLignes(histSpreadsheetId, ONGLET_HISTORIQUE, [[
      forcerTexteDate(dateClotureAffichage),
      code, nom, meta.typeChantier || "Micropieux",
      resume.joursRapportes || 0, resume.totalMicropieux || 0,
      meta.dureeChantier || "", meta.montantVendu || "",
      totalHeures.toFixed(1),
    ]]);

    await FTSDrive.setMetadonneesChantier(chantierFolderId, {
      ...meta,
      statutChantier: "Termine",
      dateFinChantier: dateClotureAffichage,
    });

    return { dateClotureAffichage, joursRapportes: resume.joursRapportes || 0, totalMicropieux: resume.totalMicropieux || 0 };
  }

  /**
   * Rouvre un chantier marqué terminé par erreur (ne retire pas la ligne
   * déjà écrite dans l'Historique — elle sert de trace, sans conséquence).
   */
  async function reouvrirChantier(chantierFolderId) {
    const meta = await FTSDrive.getMetadonneesChantier(chantierFolderId);
    const metaMisAJour = { ...meta };
    delete metaMisAJour.statutChantier;
    delete metaMisAJour.dateFinChantier;
    await FTSDrive.setMetadonneesChantier(chantierFolderId, metaMisAJour);
  }

  /**
   * Supprime toutes les données d'un jour de rapport (les 4 onglets) pour
   * un chantier — utilisée quand on supprime un rapport journalier depuis
   * la Supervision, pour que "Jours"/volumes ne le comptent plus.
   * `dateAffichage` au format JJ/MM/AAAA (comme stocké dans les Sheets).
   */
  // atelier (facultatif) : ne supprime que le rapport de cet atelier ;
  // sans atelier, supprime tous les rapports de la date (ancien comportement).
  async function supprimerRapportDate(chantierFolderId, chantierName, dateAffichage, atelier) {
    const spreadsheetId = await getOuCreerClasseurSuivi(chantierFolderId, chantierName);
    await Promise.all([
      ONGLET_MATERIEL, ONGLET_PERSONNEL, ONGLET_PRODUCTION, ONGLET_PIEUX, ONGLET_HORAIRES, ONGLET_PANNES, ONGLET_ARRETS,
      ONGLET_PX, ONGLET_BETON, ONGLET_DEBLAIS, // rapport pieux (onglets absents : rien à faire)
    ].map((onglet) => supprimerLignesDate(spreadsheetId, onglet, dateAffichage, atelier)));
  }

  /**
   * Change la date d'un rapport (ex : rapport du 26/11 envoyé par erreur le
   * 01/12) : la colonne Date de toutes les lignes de CE rapport (cet atelier)
   * passe à la nouvelle date, dans tous les onglets du suivi. Rien d'autre ne
   * bouge. Refusé si un rapport du même atelier existe déjà à la nouvelle date
   * (deux rapports ne se fusionnent pas : il faut d'abord en supprimer un).
   *
   * @param {string} ancienne  JJ/MM/AAAA
   * @param {string} nouvelle  JJ/MM/AAAA
   * @param {string} atelier   atelier du rapport ("" = rapport sans atelier)
   * @returns {Promise<number>} nombre de lignes modifiées
   */
  async function changerDateRapport(chantierFolderId, chantierName, ancienne, nouvelle, atelier, idClasseur) {
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(ancienne) || !/^\d{2}\/\d{2}\/\d{4}$/.test(nouvelle)) throw new Error("Date invalide.");
    if (ancienne === nouvelle) throw new Error("La nouvelle date est identique à l'actuelle.");
    // idClasseur : le classeur réellement affiché (évite de viser un doublon « Suivi … »)
    const spreadsheetId = idClasseur || await getOuCreerClasseurSuivi(chantierFolderId, chantierName);

    // Onglets présents (Px / Beton / Deblais n'existent qu'après un rapport pieux)
    const res = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}?fields=sheets.properties.title`, { headers: authHeader() });
    if (!res.ok) throw new Error(`Erreur lecture du classeur de suivi : ${res.status}`);
    const titres = new Set(((await res.json()).sheets || []).map((s) => s.properties.title));
    const onglets = [...Object.keys(EN_TETES_ONGLETS), ...Object.keys(EN_TETES_PIEUX)]
      .filter((o) => o !== ONGLET_STOCK && titres.has(o));

    const ranges = onglets.map((o) => "ranges=" + encodeURIComponent(`${o}!A2:Z`)).join("&");
    const lec = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values:batchGet?${ranges}`, { headers: authHeader() });
    if (!lec.ok) throw new Error(`Erreur lecture Sheets : ${lec.status}`);
    const valeurs = ((await lec.json()).valueRanges || []).map((v) => v.values || []);

    const cle = cleAtelier(atelier);
    // Même règle que la suppression : une ligne sans atelier (avant la colonne) compte pour l'atelier du rapport
    const memeRapport = (onglet, l, date) => {
      if (l[0] !== date) return false;
      const col = colonneAtelier(onglet);
      return !(col >= 0 && l[col] && cleAtelier(l[col]) !== cle);
    };

    // Un rapport existe déjà à la nouvelle date pour cet atelier ?
    onglets.forEach((o, i) => {
      if (o !== ONGLET_PRODUCTION && o !== ONGLET_PX) return;
      if (valeurs[i].some((l) => memeRapport(o, l, nouvelle))) {
        throw new Error(`Un rapport${atelier ? " de " + atelier : ""} existe déjà le ${nouvelle} sur ce chantier. Supprime-le d'abord si c'est un doublon.`);
      }
    });

    const data = [];
    onglets.forEach((o, i) => {
      valeurs[i].forEach((l, idx) => {
        if (memeRapport(o, l, ancienne)) data.push({ range: `${o}!A${idx + 2}`, values: [[forcerTexteDate(nouvelle)]] });
      });
    });
    if (!data.length) throw new Error(`Aucune ligne trouvée pour le rapport du ${ancienne}.`);

    const ecr = await fetchAvecRetry(`${API_BASE}/${spreadsheetId}/values:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ valueInputOption: "USER_ENTERED", data }),
    });
    if (!ecr.ok) throw new Error(`Erreur écriture Sheets : ${ecr.status}`);
    return data.length;
  }

  // ─── Adresses Personnel (global, hors chantier) ────────────────
  // Un seul classeur pour toute l'entreprise, rangé dans REFERENTIEL
  // (encadrement uniquement — jamais partagé avec les chefs) : sert de base
  // au calcul de distance domicile-chantier. Anciennement dans ADMINISTRATIF :
  // s'il y est encore, il est déplacé automatiquement dans REFERENTIEL.
  const NOM_CLASSEUR_ADRESSES = "Adresses Personnel FTS";
  const ONGLET_ADRESSES = "Adresses";
  const EN_TETE_ADRESSES = ["Nom", "Prénom", "Adresse"];
  let idFeuilleAdresses = null;

  async function getOuCreerFeuilleAdresses() {
    if (!window.FTSDrive) throw new Error("FTSDrive indisponible.");
    if (idFeuilleAdresses) return idFeuilleAdresses;
    const referentielId = await FTSDrive.findOrCreateFolder("REFERENTIEL", null);
    const q = encodeURIComponent(`name = '${NOM_CLASSEUR_ADRESSES}' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`);
    const resFind = await fetchAvecRetry(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id,name,parents)&spaces=drive`, { headers: authHeader() });
    if (!resFind.ok) throw new Error(`Erreur recherche feuille adresses : ${resFind.status}`);
    const fichiers = (await resFind.json()).files || [];
    const bonne = fichiers.find((f) => (f.parents || []).includes(referentielId));
    if (bonne) return (idFeuilleAdresses = bonne.id);
    if (fichiers.length) {
      // Ancien emplacement (ADMINISTRATIF) : on le déplace dans REFERENTIEL
      const f = fichiers[0];
      const anciens = (f.parents || []).join(",");
      const resMove = await fetchAvecRetry(`${DRIVE_API_BASE}/files/${f.id}?addParents=${referentielId}${anciens ? "&removeParents=" + anciens : ""}&fields=id,parents`, { method: "PATCH", headers: authHeader() });
      if (!resMove.ok) console.warn("Adresses Personnel : déplacement vers REFERENTIEL impossible", resMove.status);
      return (idFeuilleAdresses = f.id);
    }

    const resCreate = await fetchAvecRetry(API_BASE, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: { title: NOM_CLASSEUR_ADRESSES },
        sheets: [{ properties: { title: ONGLET_ADRESSES } }],
      }),
    });
    if (!resCreate.ok) {
      const err = await resCreate.json().catch(() => ({}));
      throw new Error(`Erreur création feuille adresses : ${err.error?.message || resCreate.status}`);
    }
    const created = await resCreate.json();
    const spreadsheetId = created.spreadsheetId;

    await fetchAvecRetry(`${DRIVE_API_BASE}/files/${spreadsheetId}?addParents=${referentielId}&removeParents=root&fields=id,parents`, {
      method: "PATCH", headers: authHeader(),
    });

    await ecrireValeurs(spreadsheetId, `${ONGLET_ADRESSES}!A1:C1`, [EN_TETE_ADRESSES]);
    return (idFeuilleAdresses = spreadsheetId);
  }

  async function listerAdresses() {
    const spreadsheetId = await getOuCreerFeuilleAdresses();
    const lignes = await lireOnglet(spreadsheetId, ONGLET_ADRESSES);
    return {
      spreadsheetId,
      adresses: lignes.map((r, idx) => ({ sheetRow: idx + 2, nom: r[0] || "", prenom: r[1] || "", adresse: r[2] || "" })),
    };
  }

  async function ajouterAdresse(nom, prenom, adresse) {
    const spreadsheetId = await getOuCreerFeuilleAdresses();
    await ajouterLignes(spreadsheetId, ONGLET_ADRESSES, [[nom, prenom, adresse]]);
  }

  async function modifierAdresse(spreadsheetId, sheetRow, nom, prenom, adresse) {
    await ecrireValeurs(spreadsheetId, `${ONGLET_ADRESSES}!A${sheetRow}:C${sheetRow}`, [[nom, prenom, adresse]]);
  }

  // ─── Distances domicile → chantier (cache permanent) ──────────
  // Onglet « Distances » du classeur Adresses Personnel FTS : un calcul par
  // binôme personne + chantier, réutilisé par tout le monde. Refait seulement
  // si l'adresse du domicile ou le point du chantier change.
  const ONGLET_DISTANCES = "Distances";
  const EN_TETE_DISTANCES = ["Nom", "Chantier", "Km", "Durée (min)", "Adresse domicile", "Point chantier", "Id chantier", "Calculé le"];

  async function assurerOngletDistances(spreadsheetId) {
    if (await getSheetId(spreadsheetId, ONGLET_DISTANCES) != null) return;
    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({ requests: [{ addSheet: { properties: { title: ONGLET_DISTANCES } } }] }),
    });
    await ecrireValeurs(spreadsheetId, `${ONGLET_DISTANCES}!A1:H1`, [EN_TETE_DISTANCES]);
  }

  async function listerDistances() {
    const spreadsheetId = await getOuCreerFeuilleAdresses();
    await assurerOngletDistances(spreadsheetId);
    const lignes = await lireOnglet(spreadsheetId, ONGLET_DISTANCES);
    return lignes.map((r, idx) => ({
      sheetRow: idx + 2, nom: r[0] || "", chantier: r[1] || "",
      km: parseFloat(String(r[2] || "").replace(",", ".")), min: parseFloat(String(r[3] || "").replace(",", ".")),
      adresse: r[4] || "", point: r[5] || "", chantierId: r[6] || "", date: r[7] || "",
    }));
  }

  // ─── Zones FTS (rayons autour du dépôt) ─────────────────────────
  // Onglet « Zones » du même classeur : Zone | Jusqu'à (km) | Modifié le | Par.
  // Vide ou absent → l'appli garde les valeurs par défaut (js/trajets.js).
  const ONGLET_ZONES = "Zones";
  async function lireZones() {
    const spreadsheetId = await getOuCreerFeuilleAdresses();
    if (await getSheetId(spreadsheetId, ONGLET_ZONES) == null) return null;
    const lignes = await lireOnglet(spreadsheetId, ONGLET_ZONES);
    const zones = lignes.filter((r) => r[0] && r[1]).map((r) => ({ nom: String(r[0]).trim(), max: parseFloat(String(r[1]).replace(",", ".")), date: r[2] || "", par: r[3] || "" }));
    return zones.length ? zones : null;
  }
  async function enregistrerZones(zones, date, par) {
    const spreadsheetId = await getOuCreerFeuilleAdresses();
    if (await getSheetId(spreadsheetId, ONGLET_ZONES) == null) {
      await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
        method: "POST",
        headers: { ...authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({ requests: [{ addSheet: { properties: { title: ONGLET_ZONES } } }] }),
      });
    }
    const valeurs = [["Zone", "Jusqu'à (km)", "Modifié le", "Par"], ...zones.map((z) => [z.nom, String(z.max), date, par])];
    await ecrireValeurs(spreadsheetId, `${ONGLET_ZONES}!A1:D${valeurs.length}`, valeurs);
  }

  /** Ajoute (sheetRow absent) ou remplace (sheetRow donné) une distance. Renvoie le sheetRow. */
  async function enregistrerDistance(d, sheetRow) {
    const spreadsheetId = await getOuCreerFeuilleAdresses();
    const ligne = [d.nom, d.chantier, String(Math.round(d.km * 10) / 10), String(Math.round(d.min)), d.adresse, d.point, d.chantierId, d.date];
    if (sheetRow) { await ecrireValeurs(spreadsheetId, `${ONGLET_DISTANCES}!A${sheetRow}:H${sheetRow}`, [ligne]); return sheetRow; }
    const r = await ajouterLignes(spreadsheetId, ONGLET_DISTANCES, [ligne]);
    const m = String((r && r.updates && r.updates.updatedRange) || "").match(/!A(\d+)/);
    return m ? Number(m[1]) : null;
  }

  async function supprimerAdresse(spreadsheetId, sheetRow) {
    const sheetId = await getSheetId(spreadsheetId, ONGLET_ADRESSES);
    if (sheetId == null) return;
    await fetchAvecRetry(`${API_BASE}/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: { ...authHeader(), "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: [{ deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: sheetRow - 1, endIndex: sheetRow } } }],
      }),
    });
  }

  /**
   * Avancement du chantier pour l'accueil tablette (objectif chantier).
   * Lecture seule : contrairement à getOuCreerClasseurSuivi, ne crée JAMAIS
   * le classeur s'il n'existe pas encore (aucun rapport = aucun avancement).
   * @returns {Promise<{totalMicropieux:number, joursRapportes:number, rapportAujourdhui:boolean}>}
   */
  async function avancementChantier(chantierFolderId, chantierName) {
    const nomClasseur = `Suivi ${chantierName}`;
    const q = encodeURIComponent(
      `name = '${nomClasseur.replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.spreadsheet' and '${chantierFolderId}' in parents and trashed = false`
    );
    const res = await fetchAvecRetry(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id)&spaces=drive`, { headers: authHeader() });
    if (!res.ok) throw new Error(`Erreur recherche classeur suivi : ${res.status}`);
    const data = await res.json();
    if (!data.files || !data.files.length) return { totalMicropieux: 0, joursRapportes: 0, rapportAujourdhui: false };
    const production = await lireOnglet(data.files[0].id, ONGLET_PRODUCTION);
    const jours = new Set();
    let total = 0;
    production.forEach((r) => {
      if (!r[0] || !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(r[0]).trim())) return;
      jours.add(String(r[0]).trim());
      total += Number(r[1]) || 0;
    });
    const d = new Date();
    const auj = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
    return { totalMicropieux: total, joursRapportes: jours.size, rapportAujourdhui: jours.has(auj) };
  }

  return {
    avancementChantier,
    getOuCreerClasseurSuivi,
    enregistrerDonneesRapport,
    productionDepuisPx,
    lirePassagesPx, lireMaterielSansCreer, lirePersonnelSansCreer,
    lireSuiviComplet,
    lireSuiviDetail,
    resumeChantier,
    calculerResume,
    chargerDonneesSupervision,
    lirePannesArrets,
    enregistrerStock,
    lireStock,
    parseDateFR,
    verifierPieuxDejaRealises,
    listerPointageToutesChantiers,
    modifierLignePointage,
    supprimerLignePointage,
    ajouterLignePointage,
    cloturerChantier,
    reouvrirChantier,
    supprimerRapportDate,
    changerDateRapport,
    cleAtelier,
    nomFichierRapport,
    ONGLET_MATERIEL,
    ONGLET_PERSONNEL,
    listerAdresses,
    ajouterAdresse,
    modifierAdresse,
    supprimerAdresse,
    listerDistances,
    enregistrerDistance,
    lireZones,
    enregistrerZones,
  };
})();

// Exposition explicite sur window : une déclaration top-level en const/let
// ne crée PAS de propriété window.FTSSheets automatiquement (contrairement à var),
// alors que tout le reste du code vérifie window.FTSSheets avant utilisation.
window.FTSSheets = FTSSheets;
