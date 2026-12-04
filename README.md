# Findings Explorer

OSINT-leidude (domeen, IP, e-post, kasutajanimi, pseudonüüm, krüptorahakott) otsing ja sirvimine:
veebiliides, HTTP API ja **MCP server** (`/mcp`, Streamable HTTP, protokolli versioon `2026-07-28`).

* Node.js 22, **ühtegi sõltuvust** (ei `npm install`-i, ei ehitussammu).
* Otsib eesti ja inglise keeles; märgid ja täpitähed ei ole kohustuslikud.
* Andmete segadus (topeltid, kolm ajavormingit, vigased lingid, HTML märgetes) on käsitletud ja dokumenteeritud:
  vt [Andmed](#andmed-eeldused-ja-kompromissid) ja [docs/data-analysis.md](docs/data-analysis.md).

## Käivitamine

### Podmaniga

Andmefail `data/findings.json` on repos kaasas (allikas:
<https://cyber.politsei.ee/kuulutused/findings.json>), midagi eraldi alla laadida pole vaja.

```sh
# a) ainult Podman, lisatööriistu pole vaja
podman build -t findings-explorer -f Containerfile .
podman run --rm -p 127.0.0.1:8080:8080 findings-explorer

# b) compose
podman compose up --build
```

`podman compose` on ainult ümbris: ta käivitab välise compose-pakkuja, seega peab masinas olema
`podman-compose` (`pip install podman-compose`) või `docker-compose`. Variant a) töötab alati.
Windowsis ja macOS-is peab enne käima `podman machine start`.

Kontrollitud Podman 5.8.10-ga (Windows, `podman machine`) ja Podman 6.2.1-ga (Linux): pilt ehitub, konteiner
jõuab olekusse `healthy`, UI, API ja MCP vastavad. `podman build` hoiatab, et OCI-vormingus pilt ignoreerib
`HEALTHCHECK` rida; `compose.yaml` kordab sama kontrolli, variandis a) saab lisada `--format docker`.

Seejärel: <http://127.0.0.1:8080/> (UI), <http://127.0.0.1:8080/api/findings?q=phishing> (API),
<http://127.0.0.1:8080/mcp> (MCP).

Andmefail on pildis kaasas. Selle vahetamiseks ilma uuesti ehitamata:
`podman run --rm -p 127.0.0.1:8080:8080 -v ./data:/app/data:ro,Z findings-explorer`
(`compose.yaml` teeb seda juba).

Pordi sidumine loopback-aadressile (`127.0.0.1`) on teadlik: rakendusel pole autentimist (vt
[Piirangud](#piirangud-ja-mida-ma-ei-teinud)).

### Ilma konteinerita

```sh
node --version        # >= 22
npm start             # PORT=8080, FINDINGS_PATH=./data/findings.json
npm test              # node:test, 54 testi, ~0,5 s
```

### Seaded (keskkonnamuutujad)

| Muutuja | Vaikimisi | Tähendus |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `HOST` | `0.0.0.0` | Kuhu server seotakse (konteineris peab olema `0.0.0.0`, avalikustamine on `-p 127.0.0.1:…`) |
| `FINDINGS_PATH` | `data/findings.json` | Andmefaili asukoht |
| `MCP_ALLOWED_ORIGINS` | tühi | Komaga eraldatud brauseri `Origin`-id, millel on lubatud `/mcp` kasutada (vt MCP) |

## Kasutamine

### Veebiliides

Otsingukast (sõnad peavad **kõik** leiduma), tüübifilter koos tulemuste arvuga (arv arvestab otsingut), juhtumi- ja
kuupäevafilter, leheküljed. Vastav tekst on esile tõstetud. Tulemusel klõpsates avaneb detailvaade koos
allika lingi, andmekvaliteedi märkuste ja "sama olem teistes leidudes" loendiga. Olek on URL-is
(`#/?q=…&type=…`), nii et otsingut saab jagada ja tagasinupp töötab.

### HTTP API

| Päring | Tähendus |
|---|---|
| `GET /api/findings?q=&type=&case=&from=&to=&sort=&limit=&offset=` | Otsing. `limit` 1–100 (20), `sort`: `relevance` / `newest` / `oldest`. Vastus: `total`, `facets.types`, `items[]` (+ `highlights.entity/notes` = `[algus, lõpp)` nihked) |
| `GET /api/findings/:id` | Üks leid + `related` (sama olem teistes leidudes). 404, kui id-d pole |
| `GET /api/cases` | Juhtumid koos arvude ja tüüpide jaotusega |
| `GET /api/types` | Tüüpide arvud |
| `GET /api/quality` | Mida laadimisel parandati/märgiti (lipud, näited, id kokkulangevused) |
| `GET /healthz` | Tervisekontroll |

Vead on `{ "error": { "code", "message" } }` ja HTTP 400/404; halb `limit`, tundmatu `type`, vigane kuupäev jne
annavad arusaadava teate.

### MCP

`POST /mcp`, protokolli versioon **2026-07-28**. Tööriistad:

| Tööriist | Argumendid | Tulemus |
|---|---|---|
| `search_findings` | `query`, `type`, `caseId`, `from`, `to`, `limit` (1–50, 10), `offset` | `total`, `results[]` |
| `get_finding` | `id` | `finding` + `related` |
| `list_cases` | – | `cases[]` + `unassignedFindings` |

Näide (`curl`):

```sh
curl -s http://127.0.0.1:8080/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' -H 'Mcp-Name: search_findings' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
        "name":"search_findings","arguments":{"query":"õngitsus","type":"alias","limit":3},
        "_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28",
                 "io.modelcontextprotocol/clientCapabilities":{}}}}'
```

## Arhitektuur ja otsused

```
public/            UI (HTML + üks ES-moodul + CSS), ilma raamistikuta
src/normalize.js   toorkirje → ühtne kirje + lipud, andmekvaliteedi raport
src/text.js        täpitähtede voltimine, tokeniseerimine, tüvi, ET↔EN sõnastik, päringu parser
src/search.js      mälusisene indeks: filtrid, skoorimine, esiletõstu nihked, facetid
src/api.js         JSON API marsruudid
src/mcp.js         MCP (2026-07-28) käitleja, ei tea HTTP-serverist midagi
src/server.js      http.createServer: staatika, /api, /mcp, turvapäised
test/              node:test; fikstuur peegeldab päris andmete kõiki nippe
```

### Andmete hoidmine ja otsing: mälus, lineaarne skaneerimine

~1000 kirjet (286 KB) mahub mällu mitu suurusjärku mugavamalt kui on vaja. Päris andmetel ehitub indeks
umbes 20 ms-ga ja päring võtab alla 1 ms. Kaalusin:

* **SQLite FTS5** (`node:sqlite`): hea, aga Node 22-s eksperimentaalne ja sõnastikku/tüvesid/täpitähti peaks
  niikuinii ise tegema; IP/e-posti/rahakoti osalise sobivuse jaoks pole FTS hea (token ≠ `198.51.100`).
* **Elasticsearch/Meilisearch jms**: eraldi teenus 1000 kirje jaoks on liiga suur; küll õige samm, kui andmeid
  oleks miljoneid.
* **Pöördindeks**: iga kirje tokenid arvutatakse käivitusel ette, aga päring käib kirjed ikkagi läbi. 1000 kirje
  puhul on see kiirem kui indeksi hooldus. Kui andmemaht kasvaks ~100×, oleks esimene samm pöördindeks märgetele
  ja prefiksipuu olemitele; liides (`FindingsIndex.search`) jääks samaks.

Kompromiss: andmed laetakse käivitusel; muutes faili tuleb server taaskäivitada.

### Otsingu semantika

* Päring jagatakse tühikutest sõnadeks; **kõik** peavad leiduma (AND). Skoor = iga sõna parima välja skoori summa:
  olem (täpne > algus > sisaldab) > juhtumi-/leiu-id > märkmed (täpne > prefiks > tüvi > sünonüüm) > tüübi sõnad.
* Sõna punktuatsiooniga (`198.51.100`, `C-104`, `a@b.test`) on "literaal" ja sobib alamstringina.
  Nii leiab `198.51.100` kõik selle alamvõrgu IP-d ja `C-104` selle juhtumi leiud.
* **Täpitähed**: `fold()` lööb täpimärgid maha ja säilitab stringi pikkuse, seega esiletõste nihked, mis on
  leitud voldutud tekstist, kehtivad ka algtekstil. `ookull` leiab `Öökull`i.
* **Eesti/inglise keel**:
  1. kerge "tüvi" (sõna esimesed 5 tähte, kui sõna on ≥ 6 pikk): `domeeni` leiab `Domeen`i. Lisaks peavad sõnad
     erinema ainult lõpu poolest (lühema sõna kuni 2 viimast tähte), muidu oleks `krüpteeritud` = `krüptorahakott`;
  2. väike ET↔EN sõnastik (`phishing` ↔ `õngitsus(kampaania)`, `encrypted` ↔ `šifreeritud`/`krüpteeritud`, `log` ↔ `žurnaal`, …);
  3. tüübi sõnad on otsitavad: `rahakott`/`krüptorahakott` = wallet, `domeen` = domain.
  Päris andmetel: `phishing` leiab 127 kirjet = 63 ingliskeelset + 64 eestikeelset märget.
* Järjestus: skoor, siis uuem enne, siis id. Tühja päringu korral uuemad enne.
* **Facetid**: tüübiloendurid arvestavad otsingut ja teisi filtreid, kuid mitte tüübi filtrit, nii et
  tüüpi vahetades näed kohe, kui palju tulemusi teise tüübiga oleks.

### MCP: käsitsi kirjutatud, spetsifikatsiooni järgi

Valitud revisjon **2026-07-28** erineb vanematest tuntavalt: *stateless*, **ei ole `initialize`-käepigistust, sessioone
ega GET-voogu**; iga päring kannab versiooni ja kliendi võimekused `params._meta`-s ning peegeldab neid päistesse
(`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`). Tulemused kannavad `resultType: "complete"`. Seetõttu realiseerisin
protokolli otse ega võtnud SDK-d: SDK ei pruugi selle revisjoniga kooskõlas olla ja sõltuvusi poleks siin muu jaoks vaja.
Realiseeritud (ja testitud): 

* `server/discover`, `tools/list`, `tools/call`, `ping`; `tools/list` ja discover kannavad `ttlMs`/`cacheScope`.
* Vead: puuduv/ebaühtlane päis → `400`, `-32020`; toetamata versioon → `400`, `-32022` koos `supported` loendiga;
  puuduv `_meta` → `400`, `-32602`; tundmatu meetod → `404`, `-32601`; vigane JSON → `-32700`.
  Legacy `initialize` saab `-32020` teate, mis nimetab toetatud versiooni.
* Teavitused (kehas pole `id`) → `202`, tühi keha. GET/DELETE → `405` + `Allow: POST`. Batch-massiivid → `400`.
* **`Origin`-kontroll** (DNS rebinding): kui `Origin` on olemas, peab see olema sama host või `MCP_ALLOWED_ORIGINS`-is,
  muidu `403`. Päises `Origin` mitteolevad (curl, serverid, enamik MCP kliente) pääsevad läbi.
* Tööriista argumentide vead (vale tüüp, `limit` 500, tundmatu argument) on **`isError: true` tööriistavead**,
  mitte protokollivead, et mudel saaks parandada ja uuesti proovida. Tundmatu tööriist on `-32602`.
* Vastuseks on alati JSON (SSE oleks lubatud, aga pole millekski vaja: kõik tööriistad on kiired ja ühekordsed).
  `subscriptions/listen` ja `listChanged` puuduvad (`listChanged: false`).
* Kõik tööriistad on `readOnlyHint: true`, vastused sisaldavad `structuredContent` + tekstiks serialiseeritud
  koopia (spec: "backwards compatibility") ja `outputSchema`.

**Prompt injection.** Märkmed on kolmandate osapoolte vabatekst, ja andmetes on märkmeid, mis üritavad anda
tööriista kasutavale mudelile korraldusi. Rakendus ei filtreeri neid (filtri ületamine on triviaalne ja sisu
kaotaks tõendina väärtuse), vaid iga tööriistavastus algab märkusega, et järgnev on usaldamatu andmestik, mitte
juhis; lisaks on tööriistad ainult-lugemiseks, mis piirab kahju.

### Turvalisus (UI ja API)

* Andmeväärtused sisestatakse alati `textContent`/tekstisõlmena, mitte kunagi `innerHTML`-iga; esiletõstu
  `<mark>` luuakse serveri antud nihete põhjal.
* CSP: `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'`.
  Seega ei käivituks ka `<script>`, mis kuidagi DOM-i jõuaks.
* Allika link on klõpsatav ainult `http(s)` puhul (server ja UI kontrollivad kumbki); `rel="noopener noreferrer nofollow"`.
* Staatilised failid on fikseeritud loendis (ei ole teekonna läbimist). Päringu keha piir 1 MB, otsingu pikkuse piir 200.

## Andmed: eeldused ja kompromissid

Täielik tabel (arvud, näited): [docs/data-analysis.md](docs/data-analysis.md). Põhimõte: **ühtki kirjet ei visata
minema ega "parandata" vaikides**: parandus lisab kirjele lipu (`flags`) ja algväärtus jääb alles
(`typeRaw`, `observedAtRaw`, `entityRaw`, `sourceUrlRaw`, `rawId`). `GET /api/quality` annab kokkuvõtte.

Olulisemad otsused:

* **Kirjete arv** on 1032 (ülesanne ütles "umbes 1000"); fail on `{ _meta, findings }`, mitte lihtne massiiv.
  Parser võtab mõlemad kujud.
* **Kaks id-d esineb kaks korda erineva sisuga** (`F-10401`, `F-10578`): mõlemad säilitatakse, teine saab id `…~2`.
* **Tüüp** määratakse olemi kuju järgi (5 kirjel on silt vale, nt `ipv4` domeeni küljes); silt normaliseeritakse
  (`IP`, `Domain`, ` email `, `ALIAS`). Kasutajanimi vs pseudonüüm on kujust eristamatu, usaldan silti.
* **Aeg**: ISO `Z`, ISO nihkega ja epoch-ms → **UTC ISO-8601**. UI näitab UTC-d. Ajavööndita aeg loetaks UTC-ks.
* **Juhtum**: `" c-117"`, `["C-104","C-122"]`, `null` → normaliseeritud `caseIds[]`. Mitme juhtumiga leid kuulub
  mõlemasse; juhtumita leid on "määramata". 43 toorväärtust → 40 juhtumit.
* **Kordused** (sama olem mitmes leidus, 85 olemit) jäävad eraldi vaatlusteks; detailvaade seob need kokku.
* **Märkmed** puuduvad 7 kirjel; sisaldavad HTML-i/skripti (6) ja vastuseks tööriistale mõeldud tekste (4): vt eespool.
  Neid ei muudeta.
* **Allika link**: ainult `http(s)`; `javascript:`/`data:`/tühi/skeemita linki ei aktiveerita (skeemita linki ei oletata
  `https://`-iks); `utm_*` parameetrid eemaldatakse.

### Ebaselgused ülesandes ja minu eeldused

* "Allikas ja tööriist": andmetes on ainult `sourceUrl`, tööriista välja pole. Allikas = `sourceUrl`.
* "Juhtum, mille juurde leid kuulub" on ainsuses, aga ühel kirjel on kaks juhtumit. Toetan mitut.
* Tüüpide loend ülesandes (domeen, IP, e-post, kasutajanimi, pseudonüüm, krüptorahakott) ≠ andmete siltidega (`url`
  on andmetes, aga mitte tüüp). Rahakotid on kõik `0x…` (EVM) kujul; tuvastan ka Bitcoin/Tron kuju.
* "Märkmete järgi otsimine eesti ja inglise keeles": tõlgin ma **sõnastiku** abil (~25 mõistet, mis märgetes
  esinevad), mitte masintõlkega. Sõnastik on piiratud: uued mõisted tuleks lisada `src/text.js`-i.
* MCP revisjon on `2026-07-28` (ülesande nõue), mitte vanem `initialize`-põhine voog. Vanu kliente see **ei** toeta.
* UI keel on eesti, API/MCP väljad ja veateated inglise keeles (MCP tarbijaks on mudel/tööriist).

## Piirangud ja mida ma ei teinud

* **Autentimine puudub.** Teenus on mõeldud kohalikuks/sisevõrgu kasutuseks (ja seotud loopback-aadressile). Avalikuks
  kasutuseks lisada reverse proxy autentimisega või MCP autoriseerimine (spec §Authorization).
* **Päringute sageduspiirang puudub.** Iga otsing käib kõik kirjed läbi (alla 1 ms), nii et kohalikus kasutuses
  pole see probleem; avalikus võrgus peaks piirangu tegema reverse proxy.
* **Püsivus puudub**: ainult-lugemiseks andmestik, laetakse käivitusel.
* **Eesti tüvestamine on jämedus**: viietäheline eesliide annab ka juhuslikke kokkulangevusi. Ühe leidsin päris
  andmetel (`krüpteeritud` tagastas kõik 184 rahakotti, sest jagab tüve sõnaga `krüptorahakott`); seepärast nõuab
  `sameWord()` (`src/text.js`) lisaks tüvele, et sõnad erineksid ainult lõpu poolest. See on ikkagi heuristika:
  `kasutajanimi` leiab ka märkmed sõnaga "kasutaja". Päris keeleteek (nt Estonian morph) annaks parema, aga toob
  sõltuvuse ja suurema pildi.
* **UI-l ei ole automaattesti** (kontrollitud käsitsi sirvikus); API, otsing, normaliseerimine ja MCP on
  kaetud (`npm test`).
* MCP-s puuduvad `resources`, `prompts`, `subscriptions/listen`, SSE-vastused (pole nõutud).
