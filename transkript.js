// Mezuniyet transkripti (ABÜ "Başarı Durum Belgesi") PDF ayrıştırıcı ve seçmeli hesaplayıcı.
// Tarayıcıda çalışır; hiçbir veri sunucuya gönderilmez.
export const GRADE = /^(A\+|A-|A|B\+|B-|B|C\+|C-|C|D\+|D|F|FX|EX|S|U|W|I|P|AU|T|D\.E\.|MUAF|NA)$/;
const PASS = new Set(["A+","A","A-","B+","B","B-","C+","C","C-","D+","D","S","EX","MUAF","T"]);
const FAIL = new Set(["F","FX","U"]);
export const trUpper = s => String(s||"").toLocaleUpperCase("tr-TR").replace(/\s+/g," ").trim();

export async function readPdf(pdfjs, data){
  const doc = await pdfjs.getDocument({data, isEvalSupported:false}).promise;
  let title = "";
  try { title = (await doc.getMetadata()).info?.Title || ""; } catch {}
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++){
    const tc = await (await doc.getPage(i)).getTextContent();
    pages.push(tc.items.filter(it => it.str && it.str.trim()).map(it => ({s: it.str.trim(), x: it.transform[4], y: it.transform[5]})));
  }
  return {title, pages};
}

function rowsOf(items){
  // satırları y'ye göre grupla (±2pt), her satırı x'e göre sırala
  const rows = [];
  for (const it of [...items].sort((a,b)=>b.y-a.y||a.x-b.x)){
    let r = rows.find(r => Math.abs(r.y - it.y) <= 2);
    if (!r) rows.push(r = {y: it.y, items: []});
    r.items.push(it);
  }
  rows.forEach(r => r.items.sort((a,b)=>a.x-b.x));
  return rows.sort((a,b)=>b.y-a.y);
}

const RX_YY = /^(\d)\.\s*Yarıyıl$/;
const RX_DONEM = /^(\d{4})\s*-\s*(\d{4})\s+Yılı\s+(Güz|Bahar|Yaz)\s+Dönemi$/i;

function classify({title, pages}){
  const all = pages.flat();
  const text = all.map(i=>i.s).join(" ");
  const hasOgrNo = all.some(i => /^Öğrenci No:?$/.test(i.s)) || /Öğrenci No/.test(text);
  const hasYariyil = all.some(i => RX_YY.test(i.s));
  const hasDonem = all.some(i => RX_DONEM.test(i.s));
  const tt = trUpper(title + " " + text);
  if ((/Mezuniyet Transkripti/i.test(title) || /BAŞARI DURUM BELGESİ/.test(tt)) && hasYariyil && hasOgrNo) return "mezuniyet";
  if (/TARİHSEL|TARIHSEL|NOT DÖKÜMÜ/.test(tt) || hasDonem || (hasOgrNo && !hasYariyil)) return hasOgrNo ? "tarihsel" : "tarihsel?";
  return null;
}

function parseBody({pages}){
  const all = pages.flat();
  const field = label => { const i = all.findIndex(it => it.s === label); if (i < 0) return ""; const n = all.slice(i+1).find(it => Math.abs(it.y-all[i].y) <= 2 && it.x > all[i].x); return n ? n.s : ""; };
  const info = {no: field("Öğrenci No:"), ad: field("Adı:"), soyad: field("Soyadı:"), tarih: field("Tarih:")};
  const courses = [];
  pages.forEach(items => {
    const mid = 297;
    for (const side of [0,1]){
      const col = items.filter(i => side ? i.x >= mid : i.x < mid);
      let yy = null, donem = null;
      for (const r of rowsOf(col)){
        const hy = r.items.map(i => RX_YY.exec(i.s)).find(Boolean);
        if (hy){ yy = parseInt(hy[1]); donem = hy[0]; continue; }
        const hd = r.items.map(i => RX_DONEM.exec(i.s)).find(Boolean);
        if (hd){ yy = 0; donem = `${hd[1]}-${hd[2]} ${hd[3]}`; continue; }
        const t = r.items.map(i=>i.s);
        const m = /^([A-ZÇĞİÖŞÜ]{2,5})\s?(\d{3,4}[a-z*]?)\/?$/.exec(t[0] || "");
        if (!m || yy == null) continue;
        const kod = m[1] + " " + m[2];
        const akIdx = t.findIndex((v,i) => i > 0 && /^\d+\.\d\d$/.test(v));
        if (akIdx < 0) continue;
        const ad = t.slice(1, akIdx).join(" ");
        const rest = t.slice(akIdx+1);
        const harf = rest.find(v => GRADE.test(v)) || (rest.includes("MUAF") ? "MUAF" : "");
        const acik = rest.filter(v => v !== harf).join(" ");
        if (rest.includes("A.D.") && !harf) continue;
        courses.push({kod, ad, akts: parseFloat(t[akIdx]), harf, acik, yy, donem});
      }
    }
  });
  return {info, courses};
}

// Mezuniyet transkripti bekleniyor
export function parseTranscript(doc){
  const k = classify(doc);
  if (k !== "mezuniyet") return {ok:false, reason: k && k.startsWith("tarihsel") ? "tarihsel" : "taninmadi"};
  return {ok:true, ...parseBody(doc)};
}

// Tarihsel not dökümü bekleniyor
export function parseHistorical(doc){
  const k = classify(doc);
  if (k === "mezuniyet") return {ok:false, reason:"mezuniyet"};
  if (k !== "tarihsel") return {ok:false, reason:"taninmadi"};
  return {ok:true, ...parseBody(doc)};
}

// Tarihsel dökümde geçilmiş olup karşılaştırılan listede geçilmiş görünmeyen dersler.
// ref: [{kod, ad, harf, acik}] ; onlyCodes: Set ise yalnızca bu kodlar karşılaştırılır
export function findUnrecorded(hist, ref, mufredat, onlyCodes){
  const norm = k => { k = String(k).replace(/[\/*]$/,""); return mufredat.esdeger[k] || k; };
  const passedKod = new Set(), passedAd = new Set();
  for (const c of ref) if (durumOf(c.harf, c.acik) === "Geçti"){ passedKod.add(norm(c.kod)); passedAd.add(trUpper(c.ad)); }
  const out = [], seen = new Set();
  for (const c of hist){
    if (durumOf(c.harf, c.acik) !== "Geçti") continue;
    const k = norm(c.kod);
    if (onlyCodes && !onlyCodes.has(k)) continue;
    if (passedKod.has(k) || passedAd.has(trUpper(c.ad)) || seen.has(k)) continue;
    seen.add(k); out.push(c);
  }
  return out;
}

export function durumOf(harf, acik){
  if (PASS.has(harf) || /MUAF/.test(acik||"")) return "Geçti";
  if (harf === "D.E." || harf === "P") return "Devam ediyor";
  if (FAIL.has(harf)) return "Kaldı";
  if (harf === "W") return "Çekildi";
  return null;
}

// mufredat: {gereken:{"Grup 0":7,...}, dersler:[{grup,kod,ad}], esdeger:{"GAST 396":"GMS 3109",...}}
export function evaluate(courses, mufredat){
  const rank = {"Geçti":3, "Devam ediyor":2, "Kaldı":1, "Çekildi":0};
  const byKod = new Map();
  const detay = [];
  for (const c of courses){
    let kod = c.kod.replace(/\*$/,"");
    let not = null;
    if (mufredat.esdeger[kod]){ not = `${mufredat.esdeger[kod]} eşdeğeri (eski kod)`; kod = mufredat.esdeger[kod]; }
    let cands = mufredat.dersler.filter(d => d.kod.replace(/\*$/,"") === kod);
    if (cands.length > 1){ const n = trUpper(c.ad); cands = cands.filter(d => trUpper(d.ad).split(" ").slice(0,2).every(w => n.includes(w))).concat(cands).slice(0,1); }
    const d = cands[0];
    if (!d) continue;
    const durum = durumOf(c.harf, c.acik);
    if (!durum) continue;
    detay.push({grup:d.grup, kod:d.kod, ad:d.ad, harf:c.harf || (durum==="Geçti"?"MUAF":""), durum, yy:c.yy, aciklama: not || (/MUAF/.test(c.acik)?"Muaf":null)});
    const prev = byKod.get(d.kod);
    if (!prev || rank[durum] > rank[prev]) byKod.set(d.kod, durum);
  }
  const gruplar = Object.entries(mufredat.gereken).map(([grup, gereken]) => {
    const ks = mufredat.dersler.filter(d => d.grup === grup).map(d => d.kod);
    const cnt = st => ks.filter(k => byKod.get(k) === st).length;
    const gecti = cnt("Geçti"), devam = cnt("Devam ediyor"), kaldi = cnt("Kaldı") + cnt("Çekildi");
    return {grup, gereken, gecti, devam, kaldi, eksik_simdi: Math.max(0, gereken-gecti), eksik_gecerse: Math.max(0, gereken-gecti-devam), fazla: Math.max(0, gecti+devam-gereken)};
  });
  const secilebilir = mufredat.dersler.filter(d => !["Geçti","Devam ediyor"].includes(byKod.get(d.kod)))
    .map(d => ({grup:d.grup, kod:d.kod, ad:d.ad, tekrar: byKod.has(d.kod)}));
  const bg = gruplar.map(g => { const n = g.eksik_gecerse, sec = secilebilir.filter(c => c.grup === g.grup).length;
    return {grup:g.grup, ihtiyac:n, secenek:sec, durum: n === 0 ? "Tamam" : sec >= n+1 ? "Seçenek yeterli" : "Seçenek yetersiz"}; });
  const toplam = bg.reduce((a,g)=>a+g.ihtiyac,0);
  return {gruplar, dersler: detay, secilebilir,
    toplam_eksik_simdi: gruplar.reduce((a,g)=>a+g.eksik_simdi,0), toplam_eksik_gecerse: gruplar.reduce((a,g)=>a+g.eksik_gecerse,0),
    g1_fazla: gruplar[1].fazla,
    bahar: {gruplar: bg, toplam, uyari: toplam > 6 ? "8. yarıyıl planında 6 seçmeli var; bir döneme sığmayabilir" : null}};
}
