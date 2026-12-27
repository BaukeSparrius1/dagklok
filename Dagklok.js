// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-gray; icon-glyph: clock;

// Versie 12
// Dagklok: je dag als klok, op je toegangsscherm, je beginscherm en groot in beeld.
// Afspraken komen uit de agenda van deze iPhone, taken eventueel uit je eigen Google Tasks.
// Herinneringen blijven op deze iPhone.
// Widgetparameter "start" maakt van een widget een startknop.

const VERSIE = 12;
const BRON = "https://raw.githubusercontent.com/BaukeSparrius1/dagklok/main/Dagklok.js";
const MIN = 60000;
const fm = FileManager.local();
const FILE = fm.joinPath(fm.documentsDirectory(), "dagklok.json");
const DEFAULTS = { tasks: [], rems: [], hide: [], hist: {}, mode: 24, mate: true, guard: true, lastCal: null, timer: null, url: null, queue: [], est: {}, order: [], level: 1, step: {}, from: 9 * 60, to: 21 * 60, quiet: null, lastDone: 0 };

function load() {
  try {
    if (fm.fileExists(FILE)) return { ...DEFAULTS, ...JSON.parse(fm.readString(FILE)) };
  } catch (e) { logError(e); }
  return { ...DEFAULTS };
}
const store = s => fm.writeString(FILE, JSON.stringify(s));

const base = URLScheme.forRunningScript();
const link = a => base + (base.includes("?") ? "&" : "?") + "actie=" + a;
const hm = d => d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
const timerEnd = t => t.since + t.est * MIN - t.acc;

// ---------- agenda ----------
async function readCalendar() {
  try {
    const from = new Date(); from.setHours(0, 0, 0, 0);
    const to = new Date(from); to.setDate(to.getDate() + 8);
    const cals = await Calendar.forEvents();
    const events = await CalendarEvent.between(from, to, cals);
    return {
      ok: true,
      cals: cals.map(c => ({ id: c.identifier, title: c.title, color: hex(c.color), write: c.allowsContentModifications })),
      events: events.map(e => ({
        id: e.identifier + e.startDate.getTime(), title: e.title || "Zonder titel", s: e.startDate.getTime(), e: e.endDate.getTime(),
        all: e.isAllDay, cal: e.calendar.identifier, color: hex(e.calendar.color)
      })).sort((a, b) => a.s - b.s)
    };
  } catch (e) { logError(e); return { ok: false, cals: [], events: [] }; }
}
function hex(c) { return "#" + String(c.hex).replace("#", "").slice(0, 6); }

async function addEvent(m) {
  const cals = await Calendar.forEvents();
  const cal = cals.find(c => c.identifier === m.cal) || await Calendar.defaultForEvents();
  const e = new CalendarEvent();
  e.title = m.title; e.startDate = new Date(m.s); e.endDate = new Date(m.e); e.calendar = cal;
  e.save();
}

// ---------- Google Tasks ----------
const estKey = t => t.trim().toLowerCase();
const LINK = /https:\/\/script\.google\.com\/(?:a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec/;

// Stuurt wijzigingen mee en krijgt de hele open lijst terug.
async function askGoogle(url, acties, timeout) {
  const r = new Request(url);
  r.method = "POST"; r.headers = { "Content-Type": "application/json" };
  r.body = JSON.stringify({ acties }); r.timeoutInterval = timeout;
  const raw = await r.loadString();
  let got;
  try { got = JSON.parse(raw); } catch (e) { throw new Error("Google gaf geen takenlijst terug. Controleer de link, en of bij toegang Iedereen staat."); }
  if (!got.ok) throw new Error(got.fout);
  return got;
}
function toTasks(s, taken) {
  const d = new Date(), now = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const place = t => { const i = s.order.indexOf(t.id); return i < 0 ? 1e6 : i; };
  return taken.map((t, n) => {
    // "Was ophangen 10 min": de tijd in de titel is de schatting.
    const m = t.titel.match(/\s*\b(\d{1,3}) ?(?:min|minuten)\b\.?/i), title = (m ? t.titel.replace(m[0], "").trim() : t.titel) || t.titel;
    return { id: t.id, title, dur: s.est[estKey(title)] || (m && Math.min(240, Math.max(1, +m[1]))) || 15, day: t.dag && t.dag > now ? t.dag : null, n };
  }).sort((a, b) => (a.day ? 1 : 0) - (b.day ? 1 : 0) || place(a) - place(b) || a.n - b.n).map(({ id, title, dur, day }) => ({ id, title, dur, day }));
}

// ---------- hulp ----------
// Hoeveel Dagklok helpt om te beginnen. Hoger is meer seintjes en meer houvast.
const LEVELS = [
  ["Licht", "Geen seintjes. Je kiest zelf uit je taken."],
  ["Gewoon", "Eén taak tegelijk, één seintje per dag."],
  ["Extra", "Drie seintjes per dag en een eerste stap."],
  ["Veel", "Elk uur een seintje zolang er iets openstaat."]
];

// Momenten voor een seintje om te beginnen, voor vandaag en de twee dagen erna.
// Nooit tijdens een afspraak, buiten de gekozen uren of vlak na een taak die af is.
function nudgeTimes(s, events) {
  const now = Date.now(), t = s.timer, out = [];
  if (!s.level) return out;
  const gap = (s.level === 3 ? 30 : 60) * MIN;
  const free = Math.max(now + 20 * MIN, s.lastDone + gap, t ? (t.since ? Math.max(now, timerEnd(t)) : now) + 60 * MIN : 0);
  const busy = events.filter(e => !e.all && !s.hide.includes(e.cal));
  for (let n = 0; n < 3; n++) {
    const d = new Date(); d.setDate(d.getDate() + n);
    if (n === 0 && (s.quiet === ds(d) || (s.level === 1 && ds(new Date(s.lastDone)) === ds(d)))) continue;
    const at = m => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m).getTime();
    let slots;
    if (s.level === 1) slots = [at(s.from + 60)];
    else if (s.level === 2) slots = [at(s.from + 60), at((s.from + s.to) / 2), at(s.to - 180)];
    else { slots = n === 0 ? [free] : []; for (let m = s.from; m <= s.to - 60; m += 60) slots.push(at(m)); }
    for (let x of slots.sort((a, b) => a - b)) {
      if (x < free) continue;
      for (const e of busy) if (e.s <= x && e.e > x) x = e.e + 5 * MIN;
      if (x < at(s.from) || x >= at(s.to) || (out.length && x - out[out.length - 1] < 30 * MIN)) continue;
      out.push(x);
    }
  }
  return out;
}
function nudgeText(s, t, i) {
  const step = s.step[estKey(t.title)], size = "Ongeveer " + du(t.dur) + ". ";
  if (s.level === 1) return size + "Zullen we beginnen?";
  const all = [step ? "Eerste stap: " + step : "Begin met 5 minuten. Daarna mag je stoppen.", size + "Zet de timer aan, dan zie je de tijd lopen.", "Nog niet begonnen? Dat geeft niet. Vijf minuten telt ook."];
  return all[i % all.length];
}

// ---------- meldingen ----------
async function syncNotifications(s, events) {
  const pending = await Notification.allPending();
  const mine = pending.map(n => n.identifier).filter(i => i.startsWith("dagklok-"));
  if (mine.length) await Notification.removePending(mine);
  const now = Date.now(), t = s.timer;
  const plan = s.rems.filter(r => r.at > now).sort((a, b) => a.at - b.at).slice(0, 30)
    .map(r => ["dagklok-r-" + r.id, r.title, "Herinnering", r.at]);
  if (t && t.since) {
    const end = timerEnd(t);
    plan.push(["dagklok-timer", t.title, "De tijd is om. Klaar, of nog even door?", end]);
    if (s.level === 3 && t.est >= 10) plan.push(["dagklok-half", t.title, "Je bent op de helft. Goed bezig.", end - t.est * MIN / 2]);
    for (const m of [[], [], [10], [5, 15]][s.level]) plan.push(["dagklok-door-" + m, t.title, "Nog bezig? Tik op Klaar als het af is.", end + m * MIN]);
  } else if (t && s.level > 1) plan.push(["dagklok-pauze", t.title, "Je staat op pauze. Zullen we weer verder?", now + (s.level === 3 ? 10 : 15) * MIN]);
  // iOS bewaart hooguit 64 geplande meldingen.
  nudgeTimes(s, events).slice(0, 60 - plan.length).forEach((at, i) => {
    const task = s.tasks.find(x => (!t || x.id !== t.id) && (!x.day || x.day <= ds(new Date(at))));
    if (task) plan.push(["dagklok-begin-" + i, task.title, nudgeText(s, task, i), at]);
  });
  for (const [id, title, body, at] of plan) {
    if (at <= now) continue;
    const n = new Notification();
    n.identifier = id; n.title = title; n.body = body; n.sound = "default";
    n.openURL = link("klok"); n.setTriggerDate(new Date(at));
    await n.schedule();
  }
}

// ---------- bijwerken ----------
// Haalt de nieuwste versie op. Controleert eerst of het een heel en werkend script is.
async function fetchUpdate() {
  const r = new Request(BRON + "?t=" + Date.now()); r.timeoutInterval = 20;
  const code = await r.loadString();
  if (!r.response || r.response.statusCode !== 200) throw new Error("De nieuwe versie is niet te vinden. Is de repository openbaar?");
  const m = code.match(/^const VERSIE = (\d+);$/m);
  if (!m || !code.trimEnd().endsWith("Script.complete();")) throw new Error("Het opgehaalde bestand is niet compleet.");
  const Async = Object.getPrototypeOf(async function () {}).constructor;
  new Async(code); // geeft een fout als er een tikfout in het script zit
  return { versie: Number(m[1]), code };
}
function install(code) {
  let f = FileManager.local();
  if (f.isFileStoredIniCloud(module.filename)) f = FileManager.iCloud();
  // De oude versie blijft bewaard, voor het geval dat.
  fm.writeString(fm.joinPath(fm.documentsDirectory(), "dagklok-vorige-versie.txt"), f.readString(module.filename));
  f.writeString(module.filename, code);
}

// ---------- bij je taak blijven ----------
// Een automatisering in Opdrachten roept dit aan zodra een afleidende app opengaat.
// "ja": er loopt een taak, dus terug naar de timer. Pauze, Klaar en Stoppen geven alle apps weer vrij.
async function checkFocus() {
  const s = load(), t = s.timer, now = Date.now();
  // Een vergeten timer houdt de telefoon niet eindeloos tegen.
  if (!s.guard || !t || !t.since || now > timerEnd(t) + 60 * MIN) return "nee";
  const left = Math.ceil((timerEnd(t) - now) / MIN), n = new Notification();
  n.identifier = "dagklok-focus"; n.title = "Eerst nog even: " + t.title; n.sound = "default";
  n.body = (left > 0 ? "Nog " + left + " min. " : "De tijd is om. Klaar? Tik dan op Klaar. ") + "Je mag alleen even een muziekje opzetten om aan de slag te gaan.";
  n.openURL = link("klok");
  try { await n.schedule(); } catch (e) { logError(e); }
  return "ja";
}

// ---------- widgets ----------
const DARK = { ink: "#ffffff", soft: "#a7a9ae", bg: "#17181b", track: "#ffffff", hot: "#ff6a47", card: "#212327", night: "#6d7690", day: "#3f4248" };
const LIGHT = { ink: "#17181b", soft: "#5f6167", bg: "#ffffff", track: "#17181b", hot: "#d6401f", card: "#f2f2ef", night: "#4a5060", day: "#cfcfc9" };
const INK = new Color("#ffffff"), SOFT = new Color("#a7a9ae"), HOT = new Color("#ff6a47"), BG = new Color("#17181b");

function view(s, cal) {
  const now = Date.now();
  const timed = cal.events.filter(e => !e.all && !s.hide.includes(e.cal));
  const cur = timed.filter(e => e.s <= now && e.e > now).pop();
  const midnight = new Date(); midnight.setHours(24, 0, 0, 0);
  const next = timed.find(e => e.s > now && e.s < Math.max(midnight.getTime(), now + 12 * 60 * MIN));
  const wedges = timed.map(e => ({ s: e.s, e: Math.max(e.e, e.s + 10 * MIN), color: e.color, title: e.title }));
  const t = s.timer;
  if (t) wedges.push({ s: now - t.acc - (t.since ? now - t.since : 0), e: Math.max(now, t.since ? timerEnd(t) : now + t.est * MIN - t.acc), color: "#ffffff", title: t.title, task: true });
  return { now, cur, next, wedges, timer: t, task: s.tasks[0], ok: cal.ok, rems: s.rems.map(r => r.at) };
}

function dial(size, mode, v, mono, pal = DARK, center = null) {
  const c = new DrawContext();
  c.size = new Size(size, size); c.opaque = false; c.respectScreenScale = true;
  const m = size / 2, R = m - 1, r = R * (mono ? 0.66 : 0.6);
  const d0 = new Date(v.now); d0.setHours(0, 0, 0, 0);
  const lo = mode === 24 ? d0.getTime() : v.now, hi = lo + mode * 60 * MIN;
  const mins = ms => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
  // 24 uur: middernacht onder, 12 uur 's middags boven. 12 uur: zoals een gewone klok.
  const nowA = mode === 24 ? mins(v.now) / 4 + 180 : mins(v.now) / 2;
  const angle = ms => nowA + (ms - v.now) / MIN / (mode === 24 ? 4 : 2);
  const pt = (rad, a) => new Point(m + rad * Math.sin(a * Math.PI / 180), m - rad * Math.cos(a * Math.PI / 180));
  const wedge = (r1, r2, a, b, color) => {
    const p = new Path(), n = Math.max(2, Math.ceil((b - a) / 4));
    p.move(pt(r2, a));
    for (let i = 1; i <= n; i++) p.addLine(pt(r2, a + (b - a) * i / n));
    for (let i = n; i >= 0; i--) p.addLine(pt(r1, a + (b - a) * i / n));
    p.closeSubpath(); c.addPath(p); c.setFillColor(color); c.fillPath();
  };
  wedge(r, R, 0, 360, new Color(pal.track, mono ? 0.22 : 0.12));
  for (const w of v.wedges) {
    const a = Math.max(w.s, lo), b = Math.min(w.e, hi);
    if (b <= a) continue;
    const past = w.e <= v.now, gap = mono ? 1.5 : 0.6;
    wedge(r, R, angle(a), Math.max(angle(a) + 3, angle(b) - gap), new Color(mono ? "#ffffff" : w.task ? pal.ink : w.color, past ? 0.35 : 1));
  }
  const line = (r1, r2, a, w, color) => {
    const p = new Path(); p.move(pt(r1, a)); p.addLine(pt(r2, a));
    c.addPath(p); c.setStrokeColor(color); c.setLineWidth(w); c.strokePath();
  };
  if (mono) {
    line(0, r - 2, nowA, 3, INK);
    c.setFillColor(INK); c.fillEllipse(new Rect(m - 3, m - 3, 6, 6));
  } else {
    c.setFont(Font.semiboldSystemFont(size * 0.062)); c.setTextAlignedCenter(); c.setTextColor(new Color(pal.soft));
    for (const h of mode === 24 ? [0, 6, 12, 18] : [3, 6, 9, 12]) {
      const q = pt(r - size * 0.055, mode === 24 ? h * 15 + 180 : h * 30);
      c.drawTextInRect(String(h || 24), new Rect(q.x - size * 0.08, q.y - size * 0.04, size * 0.16, size * 0.08));
    }
    for (const at of v.rems.filter(x => x > v.now && x < hi)) {
      const q = pt((r + R) / 2, angle(at)), d = Math.max(3, size / 36);
      c.setFillColor(new Color(pal.bg)); c.fillEllipse(new Rect(q.x - d - 1.5, q.y - d - 1.5, 2 * d + 3, 2 * d + 3));
      c.setFillColor(new Color(pal.ink)); c.fillEllipse(new Rect(q.x - d, q.y - d, 2 * d, 2 * d));
    }
    line(r - 2, R, nowA, Math.max(2.5, size / 55), new Color(pal.hot));
    const t = v.timer, x = v.cur || v.next;
    const top = center ? center[0] : t ? (t.since ? "klaar om" : "pauze") : v.cur ? "nu, tot" : x ? "straks" : "", mid = center ? center[1] : t ? (t.since ? hm(new Date(timerEnd(t))) : "") : v.cur ? hm(new Date(x.e)) : x ? hm(new Date(x.s)) : "vrij";
    c.setFont(Font.mediumSystemFont(size * 0.07)); c.drawTextInRect(top, new Rect(0, m - size * 0.145, size, size * 0.09));
    c.setTextColor(new Color(pal.ink)); c.setFont(Font.boldSystemFont(size * 0.13)); c.drawTextInRect(mid, new Rect(0, m - size * 0.065, size, size * 0.17));
  }
  return c.getImage();
}

function text(to, str, font, color, lines = 1) {
  const t = to.addText(str); t.font = font; t.textColor = color; t.lineLimit = lines; t.minimumScaleFactor = 0.8; return t;
}
// iOS telt deze tijd zelf door, ook als het script niet draait.
function live(to, ms, style, font, color) {
  const d = to.addDate(new Date(ms)); d.font = font; d.textColor = color; d.lineLimit = 1; d.minimumScaleFactor = 0.7;
  style === "timer" ? d.applyTimerStyle() : d.applyRelativeStyle(); return d;
}

// Wat er nu speelt: lopende taak, huidige afspraak, of de volgende.
function status(to, v, big) {
  const f = big ? 17 : 14, g = big ? 14 : 12, t = v.timer;
  if (t) {
    text(to, t.title, Font.semiboldSystemFont(f), INK, big ? 2 : 1);
    if (!t.since) return void text(to, "Pauze", Font.systemFont(g), SOFT);
    live(to, timerEnd(t), "timer", Font.boldSystemFont(big ? 26 : 20), big ? HOT : INK);
    if (!big) text(to, "klaar om " + hm(new Date(timerEnd(t))), Font.systemFont(g), INK);
    return;
  }
  const x = v.cur || v.next;
  if (!v.ok) return void text(to, "Geen toegang tot je agenda. Tik voor uitleg.", Font.systemFont(g), INK, 3);
  if (!x) { text(to, "Rest is vrij", Font.semiboldSystemFont(f), INK); return; }
  text(to, x.title, Font.semiboldSystemFont(f), INK, big ? 2 : 1);
  text(to, v.cur ? "nu, tot " + hm(new Date(x.e)) : "om " + hm(new Date(x.s)), Font.systemFont(g), INK);
  const row = to.addStack(); row.spacing = 3;
  if (big) text(row, "nog", Font.systemFont(g), SOFT);
  live(row, v.cur ? x.e : x.s, "relative", Font.systemFont(g), big ? SOFT : INK);
}

function startButton(to, v) {
  const b = to.addStack();
  b.url = link(v.timer ? "klok" : v.task ? "start" : "nieuw");
  b.backgroundColor = INK; b.cornerRadius = 12; b.setPadding(8, 12, 8, 12); b.layoutVertically();
  const dark = new Color("#17181b");
  text(b, v.timer ? "Open timer" : v.task ? "Start" : "Taak toevoegen", Font.boldSystemFont(15), dark);
  if (v.task && !v.timer) text(b, v.task.title, Font.systemFont(12), dark);
}

function buildWidget(s, cal) {
  const v = view(s, cal), fam = config.widgetFamily, w = new ListWidget();
  const isStart = String(args.widgetParameter || "").trim().toLowerCase() === "start";
  w.url = link(isStart && !v.timer ? (v.task ? "start" : "nieuw") : "klok");
  const edges = [v.now + 15 * MIN, v.cur && v.cur.e, v.next && v.next.s, v.timer && v.timer.since && timerEnd(v.timer)];
  w.refreshAfterDate = new Date(Math.min(...edges.filter(x => x && x > v.now)));

  if (fam === "accessoryInline") {
    const x = v.cur || v.next, t = v.timer;
    w.addText(t ? (t.since ? "tot " + hm(new Date(timerEnd(t))) + " " : "pauze ") + t.title : x ? (v.cur ? "tot " + hm(new Date(x.e)) : hm(new Date(x.s))) + " " + x.title : "Rest is vrij");
  } else if (fam === "accessoryCircular") {
    w.setPadding(0, 0, 0, 0);
    if (isStart) {
      w.addAccessoryWidgetBackground = true;
      const symbol = SFSymbol.named(v.timer ? "timer" : v.task ? "play.fill" : "plus");
      const row = w.addStack(); row.addSpacer();
      const i = row.addImage(symbol.image); i.imageSize = new Size(20, 20); i.tintColor = INK; row.addSpacer();
      const row2 = w.addStack(); row2.addSpacer();
      text(row2, v.timer ? "Bezig" : v.task ? "Start" : "Taak", Font.semiboldSystemFont(12), INK); row2.addSpacer();
    } else w.addImage(dial(72, 12, v, true)).centerAlignImage();
  } else if (fam === "accessoryRectangular") {
    w.setPadding(0, 0, 0, 0);
    const row = w.addStack(); row.centerAlignContent(); row.spacing = 7;
    const i = row.addImage(dial(58, 12, v, true)); i.imageSize = new Size(58, 58);
    const col = row.addStack(); col.layoutVertically(); status(col, v, false); row.addSpacer();
  } else {
    w.backgroundColor = BG; w.setPadding(10, 10, 10, 10);
    const pic = (to, n) => { const i = to.addImage(dial(n, s.mode, v, false)); i.imageSize = new Size(n, n); return i; };
    if (fam === "small") pic(w, 138).centerAlignImage();
    else if (fam === "medium") {
      const row = w.addStack(); row.spacing = 14; row.centerAlignContent(); pic(row, 138);
      const col = row.addStack(); col.layoutVertically(); status(col, v, true); col.addSpacer(8); startButton(col, v); row.addSpacer();
    } else {
      pic(w, 226).centerAlignImage(); w.addSpacer(10);
      const row = w.addStack(); row.spacing = 12; row.centerAlignContent(); row.setPadding(0, 8, 0, 8);
      const col = row.addStack(); col.layoutVertically(); status(col, v, true); row.addSpacer(); startButton(row, v);
    }
  }
  return w;
}

// ---------- groot in beeld ----------
const pad = n => String(n).padStart(2, "0");
const ds = d => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
const dd = s => { const [a, b, c] = s.split("-"); return new Date(a, b - 1, c, 12); };
const plus = (s, n) => { const d = dd(s); d.setDate(d.getDate() + n); return ds(d); };
const nm = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }, today = () => ds(new Date());
const du = m => { m = Math.max(0, Math.round(m)); return m < 60 ? m + " min" : Math.floor(m / 60) + " u" + (m % 60 ? " " + m % 60 : ""); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const DAGEN = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"], MAANDEN = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
const dayName = d => DAGEN[d.getDay()] + " " + d.getDate() + " " + MAANDEN[d.getMonth()];
const when = ms => { const d = new Date(ms), k = ds(d); return (k === today() ? "vandaag" : k === plus(today(), 1) ? "morgen" : dayName(d)) + " om " + hm(d); };

// Begrijpt zinnen als "morgen half 4 tandarts" en "over 20 min thee zetten".
const DAYS=['zondag','maandag','dinsdag','woensdag','donderdag','vrijdag','zaterdag'],NUM={een:1,één:1,twee:2,drie:3,vier:4,vijf:5,zes:6,zeven:7,acht:8,negen:9,tien:10,elf:11,twaalf:12};
function parse(txt,nowM=nm(),tod=today()){
 let s=' '+txt+' ',r={};const N='(\\d{1,3}|'+Object.keys(NUM).join('|')+')',v=x=>NUM[x.toLowerCase()]||+x;
 const take=(re,f)=>{const m=s.match(new RegExp('(?<=\\s)'+re+'(?=[\\s,.!])','i'));if(m&&f(m)!==false){s=s.replace(m[0],' ');return true}};
 take('herinner (?:me|mij)(?: (?:eraan|aan|om))?',()=>{r.kind='rem'});
 const rel=n=>{const x=nowM+n;r.start=x%1440;r.date=plus(tod,Math.floor(x/1440));r.kind='rem'};
 take('over (?:een )?half ?uur(?:tje)?',()=>rel(30))||take('over (?:een )?kwartier(?:tje)?',()=>rel(15))||take('over '+N+' ?(min|minuten|minuutjes|uur|uurtje)',m=>rel(v(m[1])*(/^u/i.test(m[2])?60:1)));
 take('overmorgen',()=>{r.date=plus(tod,2)})||take('(?:morgen(ochtend|middag|avond)|morgen)',m=>{r.date=plus(tod,1);r.part=m[1]})||take('vandaag',()=>{r.date=tod})||take('van(ochtend|middag|avond)',m=>{r.date=tod;r.part=m[1]})||take('(?:op )?('+DAYS.join('|')+')(ochtend|middag|avond)?',m=>{let n=(DAYS.indexOf(m[1].toLowerCase())-dd(tod).getDay()+7)%7||7;r.date=plus(tod,n);r.part=m[2]});
 take("'?s ?(ochtends|middags|avonds)",m=>{r.part=m[1].slice(0,-1)});
 take('(?:een )?anderhalf uur',()=>{r.dur=90})||take('(?:een )?half ?uur(?:tje)?',()=>{r.dur=30})||take('(?:een )?kwartier(?:tje)?',()=>{r.dur=15})||take(N+' ?(?:min|minuten|minuutjes)',m=>{r.dur=v(m[1])})||take(N+' uur lang',m=>{r.dur=v(m[1])*60})||take('een uur(?:tje)?',()=>{r.dur=60});
 if(r.start==null){const set=(h,m)=>{if(h>24||m>59||h*60+m<0)return false;if(r.part==='ochtend'){}else if(h<12&&(h<8||r.part==='avond'||r.part==='middag'))h+=12;r.start=(h*60+m)%1440};
 take('(?:om )?(\\d{1,2})[:.](\\d{2})(?: ?uur)?',m=>m[1].length===2?(+m[1]>23||+m[2]>59?false:void(r.start=+m[1]*60+ +m[2])):set(+m[1],+m[2]))||take('(?:om )?half '+N,m=>v(m[1])>12?false:set(v(m[1])-1||12,30))||take('(?:om )?kwart (voor|over) '+N,m=>v(m[2])>12?false:/voor/i.test(m[1])?set(v(m[2])-1||12,45):set(v(m[2]),15))||take('om '+N+'(?: uur)?',m=>set(v(m[1]),0))||take('(\\d{1,2}) ?(?:uur|u)',m=>set(+m[1],0));
 if(r.start==null&&r.part)r.start={ochtend:540,middag:840,avond:1200}[r.part]}
 if(r.start!=null&&!r.date)r.date=r.start<=nowM?plus(tod,1):tod;
 if(!r.kind)r.kind=r.start!=null||r.date?'event':'task';
 r.title=s.replace(/\s+/g,' ').replace(/^[\s,.]+|[\s,]+$/g,'').replace(/^(aan|om te|om) /i,'');r.title=r.title&&r.title[0].toUpperCase()+r.title.slice(1);return r}

// De grote klok, met de namen in de vlakken als ze passen.
function bigClock(size, mode, v, pal) {
  const c = new DrawContext(); c.size = new Size(size, size); c.opaque = false; c.respectScreenScale = true; c.setTextAlignedCenter();
  const m = size / 2, k = size / 380, R = 160 * k, r = 68 * k;
  const d0 = new Date(v.now); d0.setHours(0, 0, 0, 0);
  const lo = mode === 24 ? d0.getTime() : v.now, hi = lo + mode * 60 * MIN, nowD = new Date(v.now), nowM = nowD.getHours() * 60 + nowD.getMinutes();
  const at = min => mode === 24 ? min / 4 + 180 : min / 2, angle = ms => at(nowM) + (ms - v.now) / MIN / (mode === 24 ? 4 : 2);
  const pt = (q, a) => new Point(m + q * Math.sin(a * Math.PI / 180), m - q * Math.cos(a * Math.PI / 180));
  const wedge = (r1, r2, a, b, color) => {
    const p = new Path(), n = Math.max(2, Math.ceil((b - a) / 3));
    p.move(pt(r2, a));
    for (let i = 1; i <= n; i++) p.addLine(pt(r2, a + (b - a) * i / n));
    for (let i = n; i >= 0; i--) p.addLine(pt(r1, a + (b - a) * i / n));
    p.closeSubpath(); c.addPath(p); c.setFillColor(color); c.fillPath();
  };
  const circle = (q, d, color) => { c.setFillColor(new Color(color)); c.fillEllipse(new Rect(q.x - d, q.y - d, 2 * d, 2 * d)); };
  const line = (r1, r2, a, w, color) => { const p = new Path(); p.move(pt(r1, a)); p.addLine(pt(r2, a)); c.addPath(p); c.setStrokeColor(new Color(color)); c.setLineWidth(w); c.strokePath(); };
  const words = (t, x, y, w, f, font, color) => { c.setFont(font(f)); c.setTextColor(new Color(color)); c.drawTextInRect(t, new Rect(x - w / 2, y - f * 0.62, w, f * 1.35)); };

  circle(new Point(m, m), R, pal.card);
  // Rand: donker is nacht, licht is dag.
  if (mode === 24) { wedge(R, R + 7 * k, at(-120), at(420), new Color(pal.night)); wedge(R, R + 7 * k, at(420), at(1320), new Color(pal.day)); }
  else wedge(R, R + 7 * k, 0, 360, new Color(pal.day));
  // De vrije tijd tot de volgende afspraak.
  if (v.next && !v.cur) wedge(r, R, angle(v.now), angle(Math.min(v.next.s, hi)), new Color(pal.hot, 0.16));
  for (let h = 0; h < mode; h++) {
    line(R - 6 * k, R, at(h * 60), 1.2, pal.soft);
    if (mode === 12 || h % 3 === 0) { const q = pt(R + 18 * k, at(h * 60)); words(String(h || mode), q.x, q.y, 30, 13, Font.semiboldSystemFont, h % 6 ? pal.soft : pal.ink); }
  }

  const W = v.wedges.filter(w => w.e > lo && w.s < hi).sort((a, b) => a.s - b.s), ends = [];
  const cover = (a, b) => a !== b && a.s < b.e && b.s < a.e;
  const placed = W.map(w => {
    const two = W.some(x => cover(w, x)), lane = !two || (ends[0] || 0) <= w.s ? 0 : 1;
    ends[lane] = w.e;
    const r1 = two && lane === 0 ? (r + R) / 2 + 1 : r, r2 = two && lane === 1 ? (r + R) / 2 - 1 : R - 2 * k;
    const a = angle(Math.max(w.s, lo)) + 0.4; return { w, r1, r2, a, b: Math.max(a + 2, angle(Math.min(w.e, hi)) - 0.4) };
  });
  for (const { w, r1, r2, a, b } of placed) wedge(r1, r2, a, b, new Color(w.task ? pal.ink : w.color, w.e <= v.now ? 0.4 : 1));
  // Scriptable kan tekst niet draaien, dus de naam staat recht en alleen als hij helemaal in het vlak past.
  for (const { w, r1, r2, a, b } of placed) {
    const mid = (a + b) / 2, f = 13;
    const fits = (q, wide) => {
      for (let i = 0; i <= 8; i++) for (const [x, y] of [[(i / 8 - 0.5) * wide, -f * 0.6], [(i / 8 - 0.5) * wide, f * 0.6]]) {
        const X = q.x + x - m, Y = q.y + y - m, dist = Math.hypot(X, Y), turn = ((Math.atan2(X, -Y) * 180 / Math.PI - mid) % 360 + 540) % 360 - 180;
        if (dist < r1 + 2 || dist > r2 - 2 || Math.abs(turn) > (b - a) / 2) return false;
      }
      return true;
    };
    name: for (let n = w.title.length; n >= Math.min(5, w.title.length); n--) {
      const t = n < w.title.length ? w.title.slice(0, n).trim() + "…" : w.title, wide = t.length * f * 0.58 + 4;
      if (wide > 150) continue;
      for (const off of [0, 8, -8, 16, -16, 24, -24]) {
        const q = pt((r1 + r2) / 2 + off, mid);
        if (fits(q, wide)) { words(t, q.x, q.y, wide + 12, f, Font.semiboldSystemFont, w.task ? pal.bg : w.e <= v.now ? pal.ink : onColor(w.color)); break name; }
      }
    }
  }
  for (const x of v.rems.filter(x => x > v.now && x < hi)) { const q = pt(R - 14 * k, angle(x)); circle(q, 7, pal.bg); circle(q, 5, pal.ink); }
  line(r - 4 * k, R + 3 * k, angle(v.now), 3, pal.hot); circle(pt(R + 3 * k, angle(v.now)), 5.5, pal.hot);

  const x = v.cur || v.next, left = x ? du(Math.ceil(((v.cur ? x.e : x.s) - v.now) / MIN)) : "";
  words(hm(nowD), m, m - 13 * k, 2 * r, 32 * k, Font.boldSystemFont, pal.ink);
  words(x ? (v.cur ? "nog " : "over ") + left : v.ok ? "rest is vrij" : "", m, m + 13 * k, 2 * r - 8, 15.5 * k, Font.boldSystemFont, x ? pal.hot : pal.soft);
  if (x) words(x.title.length > 14 ? x.title.slice(0, 13).trim() + "…" : x.title, m, m + 33 * k, 2 * r - 22 * k, 14 * k, Font.mediumSystemFont, pal.soft);
  return c.getImage();
}
// Zwart of wit, wat het best leest op deze kleur.
function onColor(h) {
  const [r, g, b] = [1, 3, 5].map(i => { const x = parseInt(h.slice(i, i + 2), 16) / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3 ? "#17181b" : "#ffffff";
}

// Hoeveel minuten iets duurt, als stuk van een uur. Dezelfde schijf loopt leeg tijdens de timer.
function miniDisc(size, min, pal) {
  const c = new DrawContext(); c.size = new Size(size, size); c.opaque = false; c.respectScreenScale = true;
  const m = size / 2, a = Math.min(360, min * 6), n = Math.max(2, Math.ceil(a / 5)), p = new Path();
  c.setFillColor(new Color(pal.ink, 0.12)); c.fillEllipse(new Rect(0, 0, size, size));
  p.move(new Point(m, m)); for (let i = 0; i <= n; i++) { const q = a * i / n * Math.PI / 180; p.addLine(new Point(m + (m - 2) * Math.sin(q), m - (m - 2) * Math.cos(q))); }
  p.closeSubpath(); c.addPath(p); c.setFillColor(new Color(pal.hot)); c.fillPath();
  return c.getImage();
}
// Schakelaar tussen twee schermen, met het gekozen scherm in wit.
function tabs(w, h, names, on, pal) {
  const c = new DrawContext(), n = w / names.length; c.size = new Size(w, h); c.opaque = false; c.respectScreenScale = true; c.setTextAlignedCenter();
  const pill = (x, y, a, b, q, color) => { const p = new Path(); p.addRoundedRect(new Rect(x, y, a, b), q, q); c.addPath(p); c.setFillColor(new Color(color)); c.fillPath(); };
  pill(0, 0, w, h, 12, "#e4e4df"); pill(on * n + 3, 3, n - 6, h - 6, 10, pal.bg);
  names.forEach((t, i) => { c.setFont(i === on ? Font.boldSystemFont(16) : Font.semiboldSystemFont(16)); c.setTextColor(new Color(i === on ? pal.ink : pal.soft)); c.drawTextInRect(t, new Rect(i * n, h / 2 - 10.5, n, 23)); });
  return c.getImage();
}
function block(w, h, color, label, ink) {
  const c = new DrawContext(); c.size = new Size(w, h); c.opaque = false; c.respectScreenScale = true;
  const p = new Path(), q = Math.min(14, w / 2, h / 2); p.addRoundedRect(new Rect(0, 0, w, h), q, q); c.addPath(p); c.setFillColor(new Color(color)); c.fillPath();
  if (label) { c.setTextAlignedCenter(); c.setFont(Font.boldSystemFont(20)); c.setTextColor(new Color(ink)); c.drawTextInRect(label, new Rect(0, h / 2 - 13, w, 28)); }
  return c.getImage();
}

function disc(size, rem, pal) {
  const c = new DrawContext(); c.size = new Size(size, size); c.opaque = false; c.respectScreenScale = true;
  const m = size / 2, pt = (r, a) => new Point(m + r * Math.sin(a * Math.PI / 180), m - r * Math.cos(a * Math.PI / 180));
  c.setFillColor(new Color(pal.card)); c.fillEllipse(new Rect(1, 1, size - 2, size - 2));
  const a = Math.min(359.9, Math.abs(rem) * 6), p = new Path(), n = Math.max(2, Math.ceil(a / 4));
  if (a > 0.5) {
    p.move(new Point(m, m)); for (let i = 0; i <= n; i++) p.addLine(pt(m * 0.82, a * i / n)); p.closeSubpath(); c.addPath(p);
    if (rem > 0) { c.setFillColor(new Color(pal.hot)); c.fillPath(); } else { c.setStrokeColor(new Color(pal.hot)); c.setLineWidth(4); c.strokePath(); }
  }
  for (let i = 0; i < 12; i++) {
    const t = new Path(); t.move(pt(m * (i % 3 ? 0.88 : 0.84), i * 30)); t.addLine(pt(m * 0.94, i * 30));
    c.addPath(t); c.setStrokeColor(new Color(pal.ink)); c.setLineWidth(i % 3 ? 1.5 : 3); c.strokePath();
  }
  c.setFillColor(new Color(pal.ink)); c.fillEllipse(new Rect(m - 4, m - 4, 8, 8));
  return c.getImage();
}

async function openApp() {
  let action = (args.queryParameters && args.queryParameters.actie) || "";
  if (!action && String(args.widgetParameter || "").trim().toLowerCase() === "start") action = "start";
  const S = load();
  let table = new UITable();
  let cal = { ok: null, cals: [], events: [] }, screen = "home", result = null, note = "", told = false, shown = false, latest = null, picked = null;
  S.rems = S.rems.filter(r => r.at > Date.now());
  const el = () => S.timer.acc + (S.timer.since ? Date.now() - S.timer.since : 0);

  // Achter elkaar, zodat een oude planning nooit een nieuwe overschrijft.
  let planning = Promise.resolve();
  async function save() {
    store(S);
    try { const job = planning.then(() => syncNotifications(S, cal.events)); planning = job.catch(() => {}); await job; } catch (e) {
      logError(e);
      if (!told) { told = true; note = "Meldingen lukken nog niet. Zet ze aan bij Instellingen, Scriptable."; draw(); }
    }
  }
  async function refreshCalendar() { cal = await readCalendar(); draw(); }

  // Google Tasks: wijzigingen staan in de wachtrij tot ze zijn aangekomen, ook zonder internet.
  let busy = false, again = false, linkError = "";
  async function pull(now) {
    if (!S.url) return;
    if (busy) { again = true; return; }
    busy = true; const before = JSON.stringify(S.tasks);
    try {
      do {
        again = false;
        const sent = S.queue.length, url = S.url, got = await askGoogle(url, S.queue.slice(0, sent), 25);
        if (!now) await idle; // niet de lijst vervangen terwijl er net een taak is aangetikt
        if (S.url !== url) break;
        S.queue = S.queue.slice(sent);
        const real = id => got.nieuw[id] || id;
        for (const q of S.queue) if (q.id) q.id = real(q.id);
        for (const t of S.tasks) t.id = real(t.id);
        S.order = S.order.map(real); if (S.timer) S.timer.id = real(S.timer.id); picked = real(picked);
        // Is er intussen iets veranderd, dan eerst dat versturen.
        if (S.queue.length) again = true; else S.tasks = toTasks(S, got.taken);
        linkError = "";
      } while (again);
    } catch (e) { logError(e); linkError = String(e.message || e); }
    busy = false; draw();
    if (JSON.stringify(S.tasks) === before) store(S); else await save();
  }
  function change(a) {
    if (S.url) S.queue.push(a);
    save(); pull().catch(logError);
  }
  async function update() {
    let u;
    const job = latest || fetchUpdate(); latest = null;
    try { u = await job; } catch (e) { logError(e); return tell("Bijwerken lukt nu niet.\n" + (e.message || e)); }
    if (u.versie <= VERSIE) return tell("Je hebt al de nieuwste versie (" + VERSIE + ").");
    const a = new Alert(); a.title = "Versie " + u.versie + " staat klaar"; a.message = "Je hebt nu versie " + VERSIE + ". Je taken en instellingen blijven staan.";
    a.addAction("Bijwerken"); a.addCancelAction("Niet nu");
    if (await a.presentAlert() !== 0) return;
    try { install(u.code); } catch (e) { logError(e); return tell("Bijwerken is niet gelukt.\n" + (e.message || e)); }
    await tell("Versie " + u.versie + " staat erop. Sluit Dagklok en open het opnieuw.");
  }
  async function connect() {
    if (S.url) {
      const q = new Alert(); q.title = "Google Tasks ontkoppelen?"; q.message = "Je taken blijven in Google Tasks en in Dagklok staan, maar worden niet meer bijgewerkt." + (S.queue.length ? "\n\nWijzigingen die nog niet zijn verstuurd, komen niet meer in Google Tasks." : "");
      q.addDestructiveAction("Ontkoppelen"); q.addCancelAction("Annuleren");
      if (await q.presentAlert() === 0) { S.url = null; S.queue = []; linkError = ""; save(); }
      return;
    }
    const a = new Alert(); a.title = "Google Tasks koppelen"; a.message = "Plak hier de link van je eigen Google-script. Hoe je die maakt, staat op de installatiepagina.";
    a.addTextField("https://script.google.com/macros/s/...", ""); a.addAction("Koppelen"); a.addCancelAction("Annuleren");
    if (await a.presentAlert() !== 0) return;
    const m = a.textFieldValue(0).match(LINK);
    if (!m) return tell("Dit is niet de goede link. Hij begint met https://script.google.com en eindigt op /exec.");
    try { await askGoogle(m[0], [], 40); } catch (e) { logError(e); return tell("Koppelen lukt nog niet.\n" + (e.message || e)); }
    S.url = m[0]; S.queue = S.tasks.map(t => ({ op: "nieuw", ref: t.id, titel: t.title }));
    for (const t of S.tasks) S.est[estKey(t.title)] = t.dur;
    save(); await pull(true); await tell("Gekoppeld. Je taken staan nu ook in Google Tasks, in de lijst Mijn taken.");
  }

  // ---- bouwstenen ----
  // De app is altijd licht. Knoppen zijn hele rijen, want Scriptable maakt losse knoppen in een rij altijd blauw.
  const P = LIGHT;
  // Elke tik sluit het scherm. Pas daarna gebeurt de actie, en dan komt er een nieuw scherm. Zie de lus onderaan.
  // Zo staat er nooit een venster over een lijst heen en blijft er niets vasthangen.
  let chosen = null, idle = Promise.resolve(), release = () => {};
  const tap = (r, f) => { r.dismissOnSelect = true; r.onSelect = () => { if (chosen) return; chosen = f; idle = new Promise(done => { release = done; }); }; };
  let used = 0, rows = [], trail = [];
  const row = (h, bg) => { const r = new UITableRow(); r.height = h; used += h; r.cellSpacing = 8; r.dismissOnSelect = false; r.backgroundColor = new Color(bg || P.bg); table.addRow(r); rows.push(r); return r; };
  const cell = (r, title, sub, o = {}) => {
    const c = sub ? r.addText(title, sub) : r.addText(title);
    c.titleFont = o.font || Font.semiboldSystemFont(17); c.titleColor = new Color(o.color || P.ink);
    if (sub) { c.subtitleFont = Font.systemFont(14); c.subtitleColor = new Color(P.soft); }
    if (o.w) c.widthWeight = o.w;
    if (o.center) c.centerAligned();
    if (o.right) c.rightAligned();
    return c;
  };
  const line = (t, o = {}) => cell(row(o.h || 44, o.bg), t, o.sub, o);
  const picture = (img, h, bg) => { const c = row(h, bg).addImage(img); c.centerAligned(); };
  const wide = Math.min(420, Device.screenSize().width - 40);
  const button = (t, f, main, h) => {
    if (main) { const r = row(68, h), c = r.addImage(block(wide, 56, P.ink, t, P.bg)); c.centerAligned(); tap(r, f); return; }
    const r = row(h || 50); cell(r, t, null, { center: true, font: Font.semiboldSystemFont(16) }); tap(r, f); 
  };
  const choice = (t, value, f, o = {}) => { const r = row(o.h || 52, o.bg); cell(r, t, o.sub, { w: 60, font: o.font }); cell(r, value, null, { w: 40, right: true, font: o.valueFont || Font.semiboldSystemFont(17), color: o.valueColor }); tap(r, f); };
  const head = t => line(t, { font: Font.boldSystemFont(20), h: 50 });
  // Klok en Overzicht zijn de twee hoofdschermen. Alles daaronder opent met into() en sluit met back().
  const go = to => { trail = []; screen = to; draw(); };
  const into = to => { trail.push(screen); screen = to; draw(); };
  const back = () => { screen = trail.pop() || "home"; draw(); };
  const open1 = t => { picked = t.id; into("task"); };
  const backRow = title => { const r = row(54); cell(r, "‹  Terug", null, { w: 30, font: Font.semiboldSystemFont(17) }); cell(r, title, null, { w: 40, center: true, font: Font.boldSystemFont(17) }); cell(r, " ", null, { w: 30 }); tap(r, back); };
  const header = () => {
    const c = row(58).addImage(tabs(wide, 42, ["Klok", "Overzicht"], screen === "home" ? 0 : 1, P)); c.centerAligned();
    tap(rows[rows.length - 1], () => go(screen === "home" ? "all" : "home"));
    const top = row(42), naam = dayName(new Date());
    cell(top, naam[0].toUpperCase() + naam.slice(1), null, { w: 64, font: Font.boldSystemFont(19) }); cell(top, "Instellingen", null, { w: 36, right: true, font: Font.semiboldSystemFont(16) }); tap(top, () => into("set"));
  };

  // ---- schermen ----
  function home() {
    const v = view(S, cal);
    header();
    if (note) line(note, { h: 60, color: P.hot, font: Font.semiboldSystemFont(15) });
    if (cal.ok === false) line("Je agenda is nog niet zichtbaar.", { sub: "Ga naar Instellingen, Apps, Scriptable en zet Agenda op volledige toegang.", h: 76, color: P.hot });
    picture(bigClock(316, S.mode, v, P), 324);
    const L = S.tasks.filter(t => !t.day || t.day <= today()), t = L[0] || S.tasks[0], step = t && S.level > 1 && S.step[estKey(t.title)];
    if (S.timer) { line(S.timer.title, { sub: "De timer staat nog aan.", h: 64, bg: P.card, font: Font.boldSystemFont(20) }); button("Terug naar de timer", () => go("timer"), true, P.card); }
    else if (!t) { line("Geen taken", { sub: "Zet er één klein ding in, dan kun je beginnen.", h: 64, bg: P.card, font: Font.boldSystemFont(20) }); button("Taak toevoegen", () => add("task"), true, P.card); }
    else if (!S.level) { for (const x of (L.length ? L : S.tasks).slice(0, 3)) taskRow(x, P.card); }
    else {
      const gap = v.next && !v.cur ? Math.floor((v.next.s - v.now) / MIN) : 1e9, r = row(72, P.card);
      const c = r.addImage(miniDisc(48, t.dur, P)); c.widthWeight = 17; c.leftAligned();
      cell(r, t.title, step ? "Eerste stap: " + step : t.dur > gap ? "Je hebt nog " + du(gap) + " tot " + v.next.title + "." : "Begin je nu, dan ben je klaar om " + hm(new Date(v.now + t.dur * MIN)) + ".", { w: 83, font: Font.boldSystemFont(20) });
      tap(r, () => open1(t));
      choice(S.hist[t.title] ? "Vorige keer: " + S.hist[t.title] + " min" : "Hoe lang denk je?", du(t.dur) + "  ›", () => { picked = t.id; into("time"); }, { bg: P.card, font: Font.systemFont(16), valueFont: Font.boldSystemFont(18) });
      button("Start", () => begin(t), true, P.card);
      const more = (t, f) => { const r = row(44, P.card); cell(r, t, null, { center: true, font: Font.semiboldSystemFont(16) }); tap(r, f); };
      if (S.level > 1 && t.dur > 5) more("Alleen 5 minuten", () => begin(t, true));
      if (L.length > 1) more("Andere taak", async () => { S.tasks = [...S.tasks.filter(x => x !== t), t]; S.order = S.tasks.map(x => x.id); draw(); save(); });
    }
    row(6); choice("Toevoegen", "+", () => into("new"));
  }
  function taskRow(t, bg) {
    const r = row(60, bg), c = r.addImage(miniDisc(34, t.dur, P)); c.widthWeight = 13; c.leftAligned();
    cell(r, t.title, du(t.dur) + (t.day ? ", voor " + dayName(dd(t.day)) : ""), { w: 77 }); cell(r, "›", null, { w: 10, right: true });
    tap(r, () => open1(t));
  }
  function timer() {
    const top = row(44); cell(top, "‹  Klok", null, { font: Font.semiboldSystemFont(17) }); tap(top, () => go("home"));
    const T = S.timer, r = T.est - el() / MIN, bg = P.bg;
    line(T.title, { center: true, font: Font.boldSystemFont(23), h: 56, bg });
    const step = S.level > 1 && S.step[estKey(T.title)];
    if (step && el() < T.est * MIN / 4) line("Eerste stap: " + step, { center: true, font: Font.systemFont(16), h: 30, bg });
    picture(disc(210, r, P), 214, bg);
    line(r >= 1 ? "nog " + du(Math.ceil(r)) : r > 0 ? "nog heel even" : r > -1 ? "de tijd is om" : "al " + du(-r) + " extra", { center: true, font: Font.boldSystemFont(23), h: 40, bg });
    line(!T.since ? "Pauze" : r > 0 ? "klaar om " + hm(new Date(Date.now() + r * MIN)) : "Klaar, of nog even door?", { center: true, font: Font.systemFont(16), h: 30, bg, color: P.soft });
    if (S.level > 1 && T.since) { const p = 1 - r / T.est; line(p < 0.25 ? "Je bent begonnen. Dat is vaak het lastigste." : p < 0.75 ? "Goed bezig. Blijf bij dit ene ding." : p < 1 ? "Bijna. Rond het rustig af." : "Allebei is goed.", { center: true, font: Font.mediumSystemFont(16), h: 34, bg }); }
    if (S.mate) picture(Image.fromData(Data.fromBase64String(SCENE)), 170, bg);
    button("Klaar", done, true, bg);
    button("5 min erbij", async () => { T.est = Math.max(T.est, Math.ceil(el() / MIN)) + 5; draw(); save(); }, false, 46);
    button(T.since ? "Pauze" : "Verder", async () => { if (T.since) { T.acc = el(); T.since = 0; } else T.since = Date.now(); draw(); save(); }, false, 46);
    button(T.small ? "Genoeg voor nu" : "Stoppen", async () => { S.timer = null; go("home"); save(); }, false, 46);
  }
  function finished() {
    line("Gedaan: " + result.title, { center: true, font: Font.boldSystemFont(24), h: 90 });
    const big = Math.max(result.first, result.real);
    for (const [t, n, col] of [["Je dacht ", result.first, P.soft], ["Het duurde ", result.real, P.hot]]) {
      line(t + du(n), { h: 36 });
      const c = new DrawContext(); c.size = new Size(320, 26); c.opaque = false; c.respectScreenScale = true;
      const p = new Path(); p.addRoundedRect(new Rect(0, 0, Math.max(12, 320 * n / big), 26), 6, 6); c.addPath(p); c.setFillColor(new Color(col)); c.fillPath();
      row(40).addImage(c.getImage()).leftAligned();
    }
    if (S.tasks[0]) { line("Hierna: " + S.tasks[0].title, { sub: du(S.tasks[0].dur), h: 64, center: true }); button("Start", () => begin(S.tasks[0]), true); }
    button(S.tasks[0] ? "Genoeg voor nu" : "Terug naar de klok", () => go("home"));
  }
  // Alles over één taak, bereikbaar door erop te tikken.
  // Kiezen wat je toevoegt gebeurt in de lijst zelf. Alleen voor het typen is een venster nodig.
  function fresh() {
    backRow("Toevoegen");
    choice("Taak", "›", () => add("task"), { sub: "Iets wat je wilt doen", h: 66 });
    choice("Afspraak", "›", () => add("event"), { sub: "Komt in je agenda", h: 66 });
    choice("Herinnering", "›", () => add("rem"), { sub: "Je krijgt een melding", h: 66 });
    const known = Object.keys(S.hist).filter(t => !S.tasks.some(x => estKey(x.title) === estKey(t))).slice(-6).reverse();
    if (known.length) head("Nog een keer doen");
    for (const title of known) {
      const dur = S.est[estKey(title)] || Math.min(240, Math.max(5, Math.ceil(S.hist[title] / 5) * 5));
      const r = row(60), c = r.addImage(miniDisc(34, dur, P)); c.widthWeight = 13; c.leftAligned();
      cell(r, title, du(dur), { w: 77 }); cell(r, "+", null, { w: 10, right: true });
      tap(r, () => addTask(title, dur));
    }
  }
  const theTask = () => S.tasks.find(t => t.id === picked);
  function task() {
    const t = theTask(); if (!t) { trail = []; screen = "all"; return all(); }
    backRow("Taak");
    picture(miniDisc(120, t.dur, P), 140);
    line(t.title, { center: true, font: Font.boldSystemFont(23), h: 44 });
    if (t.day) line("voor " + dayName(dd(t.day)), { center: true, color: P.soft, font: Font.systemFont(16), h: 30 });
    if (!S.timer) button("Start", () => begin(t), true);
    choice("Hoe lang denk je?", du(t.dur) + "  ›", () => into("time"));
    if (S.level > 1) choice("Eerste stap", "›", () => askStep(t), { sub: S.step[estKey(t.title)] || "Nog niet gekozen", h: 60 });
    if (S.tasks[0] !== t) choice("Als eerste doen", "›", async () => { S.tasks = [t, ...S.tasks.filter(x => x !== t)]; S.order = S.tasks.map(x => x.id); go("home"); save(); });
    const r = row(52); cell(r, "Verwijderen", null, { color: P.hot });
    tap(r, async () => {
      const a = new Alert(); a.title = "Taak verwijderen?"; a.message = t.title; a.addDestructiveAction("Verwijderen"); a.addCancelAction("Annuleren");
      if (await a.presentAlert() !== 0) return;
      S.tasks = S.tasks.filter(x => x.id !== t.id); if (S.timer && S.timer.id === t.id) S.timer = null;
      back(); change({ op: "weg", id: t.id });
    });
  }
  function time() {
    const t = theTask(); if (!t) { trail = []; screen = "home"; return home(); }
    backRow("Tijd");
    line("Hoe lang denk je?", { sub: t.title, h: 68, font: Font.boldSystemFont(22) });
    for (const n of [...new Set([5, 10, 15, 20, 25, 30, 45, 60, 90, 120, t.dur])].sort((a, b) => a - b)) {
      const on = n === t.dur, r = row(54, on ? P.card : P.bg), c = r.addImage(miniDisc(38, n, P)); c.widthWeight = 15; c.leftAligned();
      cell(r, du(n), null, { w: 65, font: on ? Font.boldSystemFont(19) : Font.mediumSystemFont(18) }); cell(r, on ? "●" : "", null, { w: 20, right: true, color: P.hot });
      tap(r, async () => { t.dur = n; S.est[estKey(t.title)] = n; back(); save(); });
    }
  }
  function all() {
    header();
    if (linkError) line("Google Tasks is niet bereikbaar.", { sub: "Ik probeer het vanzelf opnieuw. " + linkError, h: 84, color: P.hot });
    else if (S.url) line("Deze taken staan ook in Google Tasks.", { h: 40, font: Font.systemFont(14), color: P.soft });
    const L = S.tasks.filter(t => !t.day || t.day <= today()), later = S.tasks.filter(t => !L.includes(t));
    line("Taken", { font: Font.boldSystemFont(20), h: 58, sub: L.length ? "Samen " + du(L.reduce((n, t) => n + t.dur, 0)) + ". Tik op een taak om te beginnen." : "Er staat niets open." });
    L.forEach(t => taskRow(t));
    choice("Toevoegen", "+", () => into("new"));
    if (later.length) { head("Taken voor later"); later.forEach(t => taskRow(t)); }
    // Vandaag onder elkaar. Hoe langer iets duurt, hoe hoger het blok.
    head("De rest van je dag");
    const now = Date.now(), E = cal.events.filter(e => e.e > now && ds(new Date(e.s)) <= today() && !S.hide.includes(e.cal));
    for (const e of E.filter(e => e.all)) line(e.title, { sub: "hele dag", h: 52 });
    const part = (h, color, time, title, sub, soft) => {
      const r = row(h), b = r.addImage(block(12, h - 6, color)); b.widthWeight = 7; b.leftAligned();
      cell(r, time, null, { w: 17, color: P.soft, font: Font.mediumSystemFont(15) }); cell(r, title, sub, { w: 76, color: soft ? P.soft : P.ink });
    };
    const tall = m => Math.round(46 + Math.min(180, m) / 3);
    let at = now;
    for (const e of E.filter(e => !e.all)) {
      const gap = (e.s - at) / MIN, m = (e.e - Math.max(e.s, now)) / MIN;
      if (gap >= 10) part(tall(gap), P.day, hm(new Date(at)), du(gap) + " vrij", null, true);
      part(tall(m), e.color, e.s <= now ? "nu" : hm(new Date(e.s)), e.title, e.s <= now ? "nog " + du(m) + ", tot " + hm(new Date(e.e)) : du(m) + ", tot " + hm(new Date(e.e)));
      at = Math.max(at, e.e);
    }
    if (cal.ok) part(46, P.day, at === now ? "nu" : hm(new Date(at)), "De rest is vrij", null, true);
    if (S.rems.length) head("Herinneringen");
    for (const m of [...S.rems].sort((a, b) => a.at - b.at)) { const r = row(56); cell(r, m.title, when(m.at), { w: 88 }); cell(r, "›", null, { w: 12, right: true }); tap(r, async () => {
      const a = new Alert(); a.title = m.title; a.message = when(m.at); a.addDestructiveAction("Verwijderen"); a.addCancelAction("Sluiten");
      if (await a.presentAlert() !== 0) return;
      S.rems = S.rems.filter(x => x.id !== m.id); draw(); save();
    }); }
  }
  const sw = (t, on, f, col) => { const r = row(52); if (col) cell(r, "●", null, { w: 6, color: col }); cell(r, t, null, { w: 74 }); cell(r, on ? "Aan" : "Uit", null, { w: 20, right: true, color: on ? P.ink : P.soft }); tap(r, async () => { f(); draw(); save(); }); };
  function settings() {
    // Alvast ophalen, dan hoef je na een tik op Bijwerken niet te wachten.
    if (!latest) { latest = fetchUpdate(); latest.catch(() => {}); }
    backRow("Instellingen");
    head("Hoeveel hulp wil je om te beginnen?");
    LEVELS.forEach(([t, sub], i) => {
      const on = S.level === i, r = row(64, on ? P.card : P.bg);
      cell(r, on ? "●" : "○", null, { w: 9, color: on ? P.hot : P.soft, font: Font.boldSystemFont(20) }); cell(r, t, sub, { w: 91 });
      tap(r, async () => { S.level = i; S.mate = i > 0; draw(); save(); });
    });
    if (S.level) {
      const r = row(56); cell(r, "Seintjes tussen", null, { w: 50 }); cell(r, hm(new Date(2026, 0, 1, 0, S.from)) + " en " + hm(new Date(2026, 0, 1, 0, S.to)), null, { w: 50, right: true }); tap(r, hours);
      sw("Vandaag even geen seintjes", S.quiet === today(), () => { S.quiet = S.quiet === today() ? null : today(); });
    }
    sw("Gezelschap bij de timer", S.mate, () => { S.mate = !S.mate; });
    head("De klok");
    const m = row(52); cell(m, "Laat zien", null, { w: 50 }); cell(m, S.mode === 24 ? "Hele dag" : "Komende 12 uur", null, { w: 50, right: true }); tap(m, async () => { S.mode = S.mode === 24 ? 12 : 24; draw(); save(); });
    const c = row(52); cell(c, "Agenda's kiezen", null, { w: 80 }); cell(c, "›", null, { w: 20, right: true, color: P.soft }); tap(c, () => into("cals"));
    head("Meer");
    sw("Afleidende apps tegenhouden", S.guard, () => { S.guard = !S.guard; });
    button(S.url ? "Google Tasks ontkoppelen" : "Google Tasks koppelen", connect);
    button("Bijwerken (je hebt versie " + VERSIE + ")", update);
  }
  function calendars() {
    backRow("Agenda's");
    head("Welke agenda's wil je zien?");
    if (!cal.cals.length) line("Geen agenda's gevonden.", { color: P.soft });
    for (const c of cal.cals) sw(c.title, !S.hide.includes(c.id), () => { S.hide = S.hide.includes(c.id) ? S.hide.filter(x => x !== c.id) : [...S.hide, c.id]; }, c.color);
  }
  function fill() {
    if (screen === "timer" && !S.timer) screen = "home";
    used = 0; rows = [];
    ({ home, timer, finished, all, set: settings, cals: calendars, task, time, new: fresh })[screen]();
    // Wit tot onderaan, ook als de iPhone op donker staat.
    row(Math.max(40, Device.screenSize().height - 100 - used));
  }
  // Ververst alleen wat er nu in beeld staat, bijvoorbeeld de lopende timer.
  function draw() { if (shown && !chosen) { table.removeAllRows(); fill(); table.reload(); } }

  // ---- acties ----
  async function hours() {
    const pick = async (title, m) => {
      const a = new Alert(); a.title = title; a.addAction("Tijd kiezen"); a.addCancelAction("Annuleren");
      if (await a.presentAlert() !== 0) return null;
      const p = new DatePicker(); p.initialDate = new Date(2026, 0, 1, 0, m);
      try { const d = await p.pickTime(); return d.getHours() * 60 + d.getMinutes(); } catch (e) { return null; }
    };
    const from = await pick("Vanaf hoe laat wil je seintjes?", S.from); if (from == null) return;
    const to = await pick("Tot hoe laat wil je seintjes?", S.to); if (to == null) return;
    if (to - from < 240) return tell("Kies minstens 4 uur tussen begin en eind.");
    S.from = from; S.to = to; draw(); save();
  }
  async function askStep(t) {
    const a = new Alert(); a.title = "Wat is het eerste kleine stapje?"; a.message = t.title;
    a.addTextField("Bijvoorbeeld: mand pakken", S.step[estKey(t.title)] || ""); a.addAction("Opslaan"); a.addCancelAction("Overslaan");
    if (await a.presentAlert() !== 0) return;
    const x = a.textFieldValue(0).trim(); if (x) S.step[estKey(t.title)] = x; else delete S.step[estKey(t.title)];
    draw(); save();
  }
  function begin(t, five) {
    if (!S.timer) {
      S.tasks = [t, ...S.tasks.filter(x => x !== t)]; S.order = S.tasks.map(x => x.id);
      S.timer = { id: t.id, title: t.title, est: five ? 5 : t.dur, first: t.dur, since: Date.now(), acc: 0, small: !!five };
    }
    go("timer"); save();
  }
  function done() {
    const T = S.timer; result = { title: T.title, first: T.first, real: Math.max(1, Math.round(el() / MIN)) };
    S.hist[T.title] = result.real; S.lastDone = Date.now(); S.tasks = S.tasks.filter(t => t.id !== T.id); S.timer = null;
    go("finished"); change({ op: "klaar", id: T.id });
  }
  const leaveNew = () => { if (screen === "new") back(); else draw(); };
  async function addTask(title, dur) {
    const t = { id: uid(), title, dur };
    S.est[estKey(title)] = dur; S.tasks.push(t); leaveNew(); change({ op: "nieuw", ref: t.id, titel: title });
    if (S.level > 1 && !S.step[estKey(title)]) await askStep(t);
  }
  async function add(kind) {
    const a = new Alert(), [title, message, example] = {
      task: ["Nieuwe taak", "Wat wil je doen?", "Was ophangen 10 min"],
      event: ["Nieuwe afspraak", "Wat en wanneer?", "Morgen half 4 tandarts"],
      rem: ["Nieuwe herinnering", "Waaraan, en wanneer?", "Over 20 min thee zetten"]
    }[kind];
    a.title = title; a.message = message; a.addTextField(example, ""); a.addAction("Toevoegen"); a.addCancelAction("Annuleren");
    if (await a.presentAlert() !== 0) return;
    const r = parse(a.textFieldValue(0));
    if (!r.title) return a.textFieldValue(0).trim() ? tell("Typ ook wat het is.") : undefined;
    if (kind === "task") return addTask(r.title, Math.min(240, Math.max(1, r.dur || S.est[estKey(r.title)] || 15)));
    const dur = r.dur || 60;
    let at = null;
    if (r.start != null) { const d = dd(r.date || today()); d.setHours(Math.floor(r.start / 60), r.start % 60, 0, 0); at = d.getTime(); }
    for (;;) {
      if (at == null) {
        const p = new DatePicker(), d = r.date ? dd(r.date) : new Date(); d.setMinutes(Math.ceil((d.getMinutes() + 1) / 5) * 5, 0, 0);
        p.initialDate = d; try { at = (await p.pickDateAndTime()).getTime(); } catch (e) { return; }
      }
      const q = new Alert(); q.title = r.title; q.message = when(at) + (kind === "event" ? ", " + du(dur) : "") + (at < Date.now() ? "\nDit moment is al voorbij." : "");
      if (at >= Date.now()) q.addAction("Klopt, zet erin");
      q.addAction("Andere tijd"); q.addCancelAction("Annuleren");
      const n = await q.presentAlert(); if (n < 0) return;
      if (n === 0 && at >= Date.now()) break;
      at = null;
    }
    if (kind === "rem") { const m = { id: uid(), title: r.title, at }; S.rems.push(m); leaveNew(); return save(); }
    const W = cal.cals.filter(c => c.write);
    if (!W.length) return tell("Ik kan nog niet in je agenda schrijven. Zet Agenda voor Scriptable op volledige toegang.");
    let c = W[0];
    if (W.length > 1) {
      W.sort((x, y) => Number(y.id === S.lastCal) - Number(x.id === S.lastCal));
      const q = new Alert(); q.title = "In welke agenda?"; W.forEach(x => q.addAction(x.title)); q.addCancelAction("Annuleren");
      const n = await q.presentSheet(); if (n < 0) return; c = W[n];
    }
    try { await addEvent({ title: r.title, s: at, e: at + dur * MIN, cal: c.id }); } catch (e) { logError(e); return tell("De afspraak is niet opgeslagen.\n" + e); }
    S.lastCal = c.id; leaveNew(); save(); refreshCalendar().catch(logError);
  }
  async function tell(t) { const a = new Alert(); a.title = "Dagklok"; a.message = t; a.addCancelAction("Oké"); await a.presentAlert(); }

  // ---- openen ----
  if (S.timer) screen = "timer";
  else if (action === "start" && S.url && !S.tasks.length) await pull();
  if (!S.timer && action === "start" && S.tasks.length) await begin(S.tasks[0]);
  let last = nm();
  const clock = Timer.schedule(15000, true, () => { if (screen === "timer" || (screen === "home" && nm() !== last)) {
    // Elke minuut ook kijken of er op de laptop iets is bijgekomen.
    if (nm() !== last && screen === "home") { refreshCalendar().then(() => pull()).catch(logError); }
    last = nm(); draw();
  } });
  // Bij elke keer openen de seintjes opnieuw plannen, om je afspraken heen.
  refreshCalendar().then(save).then(() => pull()).catch(logError);
  if (!S.timer && (action === "nieuw" || action === "start")) chosen = () => add("task");
  for (;;) {
    if (!chosen) {
      table = new UITable(); fill(); shown = true;
      try { await table.present(false); } finally { shown = false; }
      // De tik kan net na het sluiten binnenkomen.
      if (!chosen) await new Promise(ok => Timer.schedule(400, false, () => ok()));
      if (!chosen) break;
    }
    try { await chosen(); } catch (e) { logError(e); await tell("Dat lukte niet.\n" + (e.message || e)); }
    chosen = null; release();
  }
  clock.invalidate();
  await planning;
}

// Tekening van iemand die meewerkt tijdens de timer.
const SCENE = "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";

// ---------- start ----------
if (String(args.shortcutParameter || "").trim().toLowerCase() === "bezig") {
  Script.setShortcutOutput(await checkFocus());
} else if (config.runsInWidget) {
  const s = load();
  if (s.url && !s.queue.length) {
    try { s.tasks = toTasks(s, (await askGoogle(s.url, [], 8)).taken); } catch (e) { logError(e); }
  }
  Script.setWidget(buildWidget(s, await readCalendar()));
} else {
  try {
    await openApp();
  } catch (e) {
    logError(e);
    const a = new Alert();
    a.title = "Dagklok kon niet starten"; a.message = "Maak hier een schermafbeelding van.\n\n" + e + "\niOS " + Device.systemVersion();
    a.addCancelAction("Sluiten"); await a.presentAlert();
  }
}
Script.complete();
