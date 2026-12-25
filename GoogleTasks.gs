// Koppelt Dagklok aan je eigen Google Tasks. Draait in jouw Google-account.
// Wie de link van deze web-app heeft, kan je takenlijst lezen en aanpassen. Deel hem dus niet.
const LIJST = "@default"; // de lijst "Mijn taken"

function doGet() {
  return ContentService.createTextOutput("De koppeling met Dagklok werkt. Kopieer de link van deze pagina naar Dagklok en deel hem met niemand.");
}

// Start deze functie een keer zelf, dan vraagt Google om toestemming.
function toestemming() {
  Logger.log("Gelukt, " + lees_().length + " open taken gevonden.");
}

function doPost(e) {
  const slot = LockService.getScriptLock();
  try {
    slot.waitLock(20000);
    const vraag = JSON.parse(e.postData.contents), cache = CacheService.getScriptCache(), nieuw = {};
    for (const a of vraag.acties || []) {
      if (a.op === "nieuw") {
        // Komt dezelfde aanvraag twee keer binnen, dan maken we de taak maar een keer.
        const id = cache.get(a.ref) || Tasks.Tasks.insert({ title: a.titel }, LIJST).id;
        cache.put(a.ref, id, 21600);
        nieuw[a.ref] = id;
        continue;
      }
      const id = nieuw[a.id] || cache.get(a.id) || a.id;
      try {
        if (a.op === "klaar") Tasks.Tasks.patch({ status: "completed" }, LIJST, id);
        if (a.op === "weg") Tasks.Tasks.remove(LIJST, id);
      } catch (fout) {
        // De taak was al weg. Andere fouten geven we door.
        if (!/not found|404|invalid task id|missing task/i.test(String(fout))) throw fout;
      }
    }
    return antwoord_({ ok: true, nieuw: nieuw, taken: lees_() });
  } catch (fout) {
    return antwoord_({ ok: false, fout: String(fout) });
  } finally {
    slot.releaseLock();
  }
}

function lees_() {
  const alles = [];
  let pagina;
  do {
    const r = Tasks.Tasks.list(LIJST, { showCompleted: false, maxResults: 100, pageToken: pagina });
    for (const t of r.items || []) if (t.title && t.title.trim()) alles.push({ id: t.id, titel: t.title, dag: t.due ? t.due.slice(0, 10) : null, plek: t.position });
    pagina = r.nextPageToken;
  } while (pagina);
  return alles.sort((a, b) => a.plek < b.plek ? -1 : a.plek > b.plek ? 1 : 0);
}

function antwoord_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
