/**
 * accueil-securite-pdf.js — PDF du registre « Accueil sécurité chantier »
 *
 * Sorti de accueil-securite/index.html (08/12/2026) pour que la boîte
 * d'envoi de la tablette puisse refaire le PDF au moment de l'envoi :
 * le registre est cumulatif (signatures de tout le chantier), et un accueil
 * fait sans réseau doit être fusionné avec le registre du Drive tel qu'il
 * est à l'envoi (un autre accueil a pu être signé entre-temps).
 *
 * generer(d) → Blob PDF, d = { date, dossier, chantier, responsable,
 *   sections: { sec_N, so_N, preciser_N }, signatures: [{ date, nom, entreprise, signatureUrl }] }
 * Nécessite jsPDF (window.jspdf).
 */
const FTSAccueilSecuPdf = (() => {
  let logoPromesse = null;
  function chargerLogo() {
    if (!logoPromesse) {
      logoPromesse = fetch('/assets/logo-fts.png').then((r) => r.blob()).then((b) => new Promise((ok, ko) => {
        const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = ko; fr.readAsDataURL(b);
      })).catch((e) => { console.warn('Logo non chargé :', e); logoPromesse = null; return null; });
    }
    return logoPromesse;
  }
  function formatDate(x) { if (!x) return ''; const [a, m, j] = String(x).split('-'); return j + '/' + m + '/' + a; }

  async function generer(d) {
    if (!window.jspdf) throw new Error('Outil PDF non chargé : recharge la page.');
    const logo = await chargerLogo();
    const sec = d.sections || {};
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const W=210, H=297, M=10;
    const C_ANTH=[58,58,58], C_JAUNE=[245,168,0], C_GRIS=[232,232,232], C_BORD=[195,195,195], C_TXT=[40,40,40], C_WHITE=[255,255,255];
    let y = M;

    // Titre
    doc.setFont('helvetica','bold'); doc.setFontSize(14); doc.setTextColor(...C_ANTH);
    doc.text('ACCUEIL SÉCURITÉ CHANTIER', W/2, y+6, {align:'center'}); y+=12;

    // En-tête
    doc.setFillColor(255,255,255); doc.setDrawColor(...C_BORD);
    doc.rect(M, y, 42, 22, 'FD');
    if (logo) doc.addImage(logo, 'JPEG', M+1, y+1, 40, 20);

    const infoX=M+44, infoW=W-M-infoX-M, rh=22/4;
    const dossierVal = d.dossier || '';
    const chantierRaw = d.chantier || '';
    const chantierSansCode = dossierVal && chantierRaw.toUpperCase().startsWith(dossierVal.toUpperCase())
      ? chantierRaw.slice(dossierVal.length).trim()
      : chantierRaw;
    const infos = [
      ['DATE', formatDate(d.date)],
      ['N° DOSSIER', dossierVal],
      ['CHANTIER', chantierSansCode],
      ['RESPONSABLE', d.responsable || ''],
    ];
    infos.forEach(([l,v],i) => {
      const ry = y + i*rh;
      doc.setFillColor(...C_JAUNE); doc.rect(infoX, ry, 30, rh, 'FD');
      doc.setFont('helvetica','bold'); doc.setFontSize(6.5); doc.setTextColor(...C_ANTH);
      doc.text(l, infoX+2, ry+rh/2+1.2);
      doc.setFillColor(...C_WHITE); doc.setDrawColor(...C_BORD); doc.rect(infoX+30, ry, infoW-30, rh, 'FD');
      doc.setFont('helvetica','normal'); doc.text(v||'', infoX+32, ry+rh/2+1.2);
    });
    y += 24;

    // Légende
    doc.setFillColor(...C_GRIS); doc.rect(M, y, W-2*M, 6, 'FD');
    doc.setFont('helvetica','italic'); doc.setFontSize(7); doc.setTextColor(...C_ANTH);
    doc.text('OK = consigne donnée, vérification faite   -   S.O. = sans objet sur ce chantier', M+3, y+4); y+=8;

    // Sections
    const sectionsData = [
      {num:1, titre:"Objectifs du chantier", texte:"Décrire les objectifs du chantier. Présentation du travail attendu et des consignes particulières. S'appuyer sur le dossier chantier (plans, …).", preciser:false},
      {num:2, titre:"Circulation sur le chantier", texte:"Montrer : Base vie, Zone de travail, Zone de livraison, Zone de stockage. Indiquer les zones de circulation des engins. Décrire les procédures d'accès. Maintenir les zones dégagées. Ne pas être dans la zone de circulation d'un engin sans contact visuel.", preciser:true, labelP:"Procédures d'accès au chantier"},
      {num:3, titre:"Protections collectives", texte:"Baliser, protéger toutes les ouvertures dans le sol. Mettre et maintenir les protections sur les aciers. Travaux en hauteur : nacelle, PIRL, …", preciser:true, labelP:"Tranchées, regards ouverts, …"},
      {num:4, titre:"EPI – Équipements de Protection Individuelle", texte:"Obligatoires : Vêtement HV, tenue, chaussures/bottes, casque. Projection : lunettes/visière. Bruit : casque/coquilles/bouchons. Poussière : masque. Hauteur : harnais+longe. Soudure : tablier, gants ignifugés, écran. Chalumeau : vêtements propres, lunettes teintées.", preciser:false},
      {num:5, titre:"Réseaux", texte:"Respecter les distances de sécurité (< 50 000 V : 3 m / > 50 000 V : 5 m). Présenter les réseaux via les DICT et plans des concessionnaires.", preciser:false},
      {num:6, titre:"Engins, matériels et manutention", texte:"Vérifier CACES et autorisations de conduite. Contrôles périodiques : accessoires levage < 12 mois, engins levage < 6 mois. Respecter la CMU. Mise à la terre du groupe électrogène. Bonne position pour lever une charge.", preciser:false},
      {num:7, titre:"Soudure et Chalumeau", texte:"Bouteilles sanglées, verticales, avec protection robinets. Éloigner matériaux combustibles, extincteur à proximité. Vérifier les flexibles. Vêtements propres.", preciser:false},
      {num:8, titre:"Travaux en fouille", texte:"Présenter les moyens de prévention de la fiche d'évaluation du risque ensevelissement rédigée pour le chantier.", preciser:false},
      {num:9, titre:"Conduite à tenir en cas d'accident", texte:"Préciser le personnel SST. Présenter et afficher la consigne 'en cas d'accident'. Localisation de la trousse de secours. Localisation des extincteurs.", preciser:false},
      {num:10, titre:"Ordre sur le chantier", texte:"Ranger et nettoyer les postes de travail. Trier les déchets.", preciser:true, labelP:"Moyens mis à disposition"},
      {num:11, titre:"Hygiène", texte:"Se laver les mains avant les repas. Changer de vêtements en début et fin de poste. Maintenir les locaux propres.", preciser:false},
      {num:12, titre:"Manutention manuelle", texte:"Bonne position pour lever/poser/déplacer : plier les genoux, garder le dos droit. Répartir le poids en portant à plusieurs si nécessaire.", preciser:true, labelP:"Matériel de manutention disponible"},
      {num:13, titre:"Outillage portatif", texte:"Maintenir les machines à deux mains. Ne jamais enlever les protections. Vigilance avec l'inertie du disque. Vérifier le type et l'état du disque.", preciser:false},
      {num:14, titre:"Produits dangereux", texte:"Ciment : porter les EPI. Refermer les contenants après usage. Travailler à l'écart de toute source d'inflammation. Ne pas transvaser sans étiqueter.", preciser:false},
      {num:15, titre:"Autres risques particuliers / Consignes particulières", texte:"", preciser:true, labelP:"Risques et consignes particuliers du chantier"},
    ];

    sectionsData.forEach(s => {
      if (y > H - 30) { doc.addPage(); y = M; }
      const checked = !!sec['sec_' + s.num];
      const sansObjet = !checked && !!sec['so_' + s.num];
      const precVal = s.preciser ? String(sec['preciser_' + s.num] || '') : '';

      // Fond selon état
      doc.setFillColor(...(checked ? [245,168,0] : [248,248,248]));
      doc.rect(M, y, W-2*M, 7, 'F');
      doc.setDrawColor(...C_BORD); doc.rect(M, y, W-2*M, 7, 'S');

      // Numéro
      doc.setFillColor(...(checked ? C_ANTH : C_ANTH));
      doc.circle(M+4.5, y+3.5, 3.5, 'F');
      doc.setFont('helvetica','bold'); doc.setFontSize(6.5); doc.setTextColor(...C_WHITE);
      doc.text(String(s.num).padStart(2,'0'), M+4.5, y+4.5, {align:'center'});

      // Titre
      doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...C_ANTH);
      doc.text(s.titre, M+11, y+4.5);

      // Coche
      if (checked) {
        doc.setFont('helvetica','bold'); doc.setFontSize(9); doc.setTextColor(0,100,0);
        doc.text('OK', W-M-4, y+4.8, {align:'center'});
      } else if (sansObjet) {
        doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(110,110,110);
        doc.text('S.O.', W-M-4.5, y+4.8, {align:'center'});
      } else {
        doc.setDrawColor(...C_BORD); doc.rect(W-M-7, y+1.5, 5, 4, 'S');
      }
      y += 8;

      // Texte si présent
      if (s.texte && y < H - 20) {
        doc.setFont('helvetica','normal'); doc.setFontSize(7); doc.setTextColor(90,90,90);
        const lines = doc.splitTextToSize(s.texte, W-2*M-8);
        if (y + lines.length * 3.5 < H - 20) {
          doc.text(lines, M+4, y+2.5);
          y += lines.length * 3.5 + 2;
        }
      }

      // À préciser
      if (s.preciser && precVal) {
        doc.setFillColor(255,252,230); doc.rect(M+2, y, W-2*M-4, 6, 'F');
        doc.setFont('helvetica','bold'); doc.setFontSize(6.5); doc.setTextColor(...C_JAUNE);
        doc.text('À PRÉCISER : ', M+4, y+4);
        doc.setFont('helvetica','normal'); doc.setTextColor(...C_ANTH);
        doc.text(precVal.toUpperCase(), M+26, y+4);
        y += 7;
      }
      y += 1;
    });

    // Signatures
    if (y > H - 80) { doc.addPage(); y = M; }
    doc.setFillColor(...C_ANTH); doc.rect(M, y, W-2*M, 7, 'F');
    doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(...C_WHITE);
    doc.text("SIGNATURES — Je reconnais avoir reçu et compris les consignes de sécurité", M+3, y+4.8);
    y += 9;

    // En-têtes colonnes signatures
    const sigCols = [28, 52, 32, 78]; // widths
    const sigX = [M, M+28, M+80, M+112];
    const sigLabels = ['DATE','NOM & PRÉNOM','ENTREPRISE','SIGNATURE'];
    doc.setFillColor(...C_GRIS); doc.rect(M, y, W-2*M, 6, 'FD');
    doc.setFont('helvetica','bold'); doc.setFontSize(6.5); doc.setTextColor(...C_ANTH);
    sigLabels.forEach((l,i) => doc.text(l, sigX[i]+2, y+4));
    y += 7;

    const ROW_H = 16;
    const listeSignatures = Array.isArray(d.signatures) ? d.signatures : [];
    listeSignatures.forEach((sig, idx) => {
      if (y + ROW_H > H - M) {
        doc.addPage(); y = M;
        // Répète les en-têtes de colonnes en haut de la nouvelle page
        doc.setFillColor(...C_GRIS); doc.rect(M, y, W-2*M, 6, 'FD');
        doc.setFont('helvetica','bold'); doc.setFontSize(6); doc.setTextColor(...C_ANTH);
        sigLabels.forEach((l,i) => doc.text(l, sigX[i]+2, y+4));
        y += 7;
      }
      if (idx % 2 === 1) { doc.setFillColor(248,248,248); doc.rect(M, y, W-2*M, ROW_H, 'F'); }
      doc.setDrawColor(...C_BORD); doc.rect(M, y, W-2*M, ROW_H, 'S');
      sigX.forEach((x,ci) => doc.line(x, y, x, y+ROW_H));

      doc.setFont('helvetica','normal'); doc.setFontSize(8); doc.setTextColor(...C_TXT);
      if (sig.date) doc.text(formatDate(sig.date), M+2, y+ROW_H/2+1.5);
      if (sig.nom) doc.text(sig.nom, M+30, y+ROW_H/2+1.5);
      if (sig.entreprise) doc.text(sig.entreprise, M+82, y+ROW_H/2+1.5);
      if (sig.signatureUrl) doc.addImage(sig.signatureUrl, 'JPEG', M+114, y+1, 74, ROW_H-2);
      y += ROW_H;
    });

    return doc.output('blob');
  }

  return { generer, chargerLogo };
})();
if (typeof window !== 'undefined') window.FTSAccueilSecuPdf = FTSAccueilSecuPdf;
