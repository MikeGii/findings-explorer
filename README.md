# Findings Explorer

Rakendus OSINT-leidude otsimiseks ja sirvimiseks. Leid on üks olem (domeen, IP-aadress, e-posti aadress,
kasutajanimi, pseudonüüm või krüptorahakott) koos juhtumi, vaatlusaja, allika ja märkmetega.

Rakendusel on kolm liidest:

* **veebiliides** otsingukasti, filtrite ja detailvaatega;
* **HTTP API** (`/api/...`);
* **MCP server** (`/mcp`, Streamable HTTP, protokolli versioon `2026-07-28`) tehisaru tööriistadele.

Otsing töötab eesti ja inglise keeles. Täpitähed ja suurtähed ei ole kohustuslikud.

## Sisukord

1. [Mida on vaja](#mida-on-vaja)
2. [Käivitamine samm-sammult](#käivitamine-samm-sammult)
3. [Kasutamine](#kasutamine)
4. [Arhitektuur ja otsused](#arhitektuur-ja-otsused)
5. [Andmed: eeldused ja kompromissid](#andmed-eeldused-ja-kompromissid)
6. [Piirangud ja mida ma ei teinud](#piirangud-ja-mida-ma-ei-teinud)

## Mida on vaja

Rakendusel endal **ei ole ühtegi npm-sõltuvust**: `npm install` ei ole vajalik ja ehitussammu ei ole.
Arvutis peab olema Git ja **üks** kahest käituskeskkonnast.

| Tarkvara | Milleks | Märkus |
|---|---|---|
| [Git](https://git-scm.com/) | koodi allalaadimiseks | |
| [Podman](https://podman.io/docs/installation) | variant A: rakendus konteineris | Kontrollitud versioonidega 5.8 (Windows) ja 6.2 (Linux). Node.js-i ei ole sel juhul arvutisse vaja. |
| [Node.js](https://nodejs.org/) 22 või uuem | variant B: rakendus otse arvutis; ka testide jaoks | npm tuleb Node.js-iga kaasa. |

Lisaks, ainult siis, kui soovid kasutada käsku `podman compose`: `podman-compose` või `docker-compose`.
Põhjus on [allpool](#podman-compose).

Andmefail `data/findings.json` on repos kaasas
(allikas: <https://cyber.politsei.ee/kuulutused/findings.json>). Eraldi alla laadida ei ole midagi vaja.

## Käivitamine samm-sammult

### 1. Laadi kood alla

```sh
git clone https://github.com/MikeGii/findings-explorer.git
cd findings-explorer
```

### 2. Käivita rakendus

#### Variant A: Podmaniga

1. Ainult Windowsis ja macOS-is: käivita Podmani virtuaalmasin. Linuxis jäta see samm vahele.

   ```sh
   podman machine init     # ainult esimesel korral
   podman machine start
   ```

2. Ehita konteineritõmmis.

   ```sh
   podman build -t findings-explorer -f Containerfile .
   ```

3. Käivita konteiner.

   ```sh
   podman run --rm -p 127.0.0.1:8080:8080 findings-explorer
   ```

   Terminali ilmub rida `findings-explorer: 1032 findings loaded, listening on http://0.0.0.0:8080`.

Port on seotud ainult kohaliku aadressiga `127.0.0.1`. See on teadlik valik, sest rakendusel ei ole
autentimist (vt [Piirangud](#piirangud-ja-mida-ma-ei-teinud)).

#### Variant B: ilma konteinerita

1. Kontrolli Node.js-i versiooni. See peab olema 22 või uuem.

   ```sh
   node --version
   ```

2. Käivita rakendus.

   ```sh
   npm start
   ```

   Server kuulab vaikimisi ainult kohalikul aadressil `127.0.0.1`, samal põhjusel mis variandis A.

### 3. Ava rakendus

| Aadress | Mis seal on |
|---|---|
| <http://127.0.0.1:8080/> | veebiliides |
| <http://127.0.0.1:8080/api/findings?q=phishing> | HTTP API näidispäring |
| <http://127.0.0.1:8080/healthz> | tervisekontroll, vastab `{"status":"ok","findings":1032}` |
| `http://127.0.0.1:8080/mcp` | MCP otspunkt (ainult `POST`) |

### 4. Peata rakendus

Vajuta terminalis `Ctrl+C`.

### Testide käivitamine

Vajab Node.js-i (variant B).

```sh
npm test
```

Käivitub 62 testi, aega kulub umbes pool sekundit.

### podman compose

Sama asja saab käivitada ühe käsuga:

```sh
podman compose up --build      # peatamine: Ctrl+C, seejärel podman compose down
```

`podman compose` ei ole iseseisev tööriist. See käivitab välise compose-programmi, seega peab arvutis olema
`podman-compose` (`pip install podman-compose`) või `docker-compose`. Kui kumbagi ei ole, kasuta varianti A.

`compose.yaml` lisab variandile A turvaseaded: kirjutuskaitstud juurfailisüsteem, kõik lisaõigused
(*capabilities*) eemaldatud, `no-new-privileges`. Andmekaust on ühendatud kirjutuskaitstud köitena, nii et
andmefaili saab vahetada tõmmist uuesti ehitamata.

### Seaded (keskkonnamuutujad)

| Muutuja | Vaikimisi | Tähendus |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `HOST` | `127.0.0.1` | Aadress, millel server kuulab. Vaikimisi ainult kohalik aadress, sest autentimist ei ole. Konteineris on `0.0.0.0` (seab `Containerfile`); välja paistab ainult see, mida lubab `-p 127.0.0.1:…`. |
| `ALLOWED_HOSTS` | tühi | Komaga eraldatud hostinimed, millele server lisaks `localhost`-ile, `127.0.0.1`-le ja `[::1]`-le vastab (vt [Turvalisus](#turvalisus-veebiliides-ja-api)) |
| `FINDINGS_PATH` | `data/findings.json` | Andmefaili asukoht |
| `MCP_ALLOWED_ORIGINS` | tühi | Komaga eraldatud brauseri `Origin`-väärtused, millel on lubatud `/mcp` kasutada (vt [MCP](#mcp-käsitsi-kirjutatud-spetsifikatsiooni-järgi)) |

### Levinud probleemid

* **`podman` ei ole äratuntav käsk** (Windows, kohe pärast paigaldust). Terminal avati enne Podmani
  paigaldamist. Sulge terminal ja ava uus.
* **Port 8080 on hõivatud.** Podmaniga vali teine port: `podman run --rm -p 127.0.0.1:9090:8080 findings-explorer`.
  Ilma konteinerita: `PORT=9090 npm start` (PowerShellis `$env:PORT=9090; npm start`).
* **`podman build` hoiatab `HEALTHCHECK is not supported for OCI image format`.** Hoiatus on ohutu. OCI-vormingus
  tõmmis ei salvesta tervisekontrolli. Kui seda on vaja, lisa `--format docker`. `compose.yaml` kirjeldab sama
  kontrolli ise.
* **`Cannot read findings file`.** Andmefaili ei ole kohas `data/findings.json`. Kontrolli, et käivitad käsu
  repo juurkaustas, või määra `FINDINGS_PATH`.

## Kasutamine

### Veebiliides

* **Otsingukast.** Mitme sõna korral peavad leiduma kõik sõnad. Vasted on tulemustes esile tõstetud.
* **Tüübifilter.** Iga tüübi juures on tulemuste arv, mis arvestab otsingut.
* **Juhtumi ja kuupäevavahemiku filter**, järjestuse valik (asjakohasus, uuemad enne, vanemad enne), tulemuste
  lehitsemine. Nupp "Tühjenda filtrid" ilmub, kui mõni filter on peal.
* **Juhtumi kokkuvõte.** Kui juhtum on valitud, näitab kast tulemuste kohal leidude arvu, ajavahemikku ja
  tüüpide jaotust kogu juhtumis.
* **Tühi tulemus** ütleb, mida muuta: millise filtri eemaldamine või millise sõna lihtsustamine aitaks.
* **Detailvaade** avaneb tulemusel klõpsates. Seal on kõik väljad, link allikale, andmekvaliteedi märkused ja
  loend "Sama olem teistes leidudes". Nupp "Kopeeri" paneb olemi lõikelauale.
* **Klaviatuur.** Klahv `/` viib otsingukasti, tüübifiltris saab liikuda nooleklahvidega. Kõik nupud ja väljad
  on vähemalt 44 px kõrged.

Otsingu olek on aadressis (`#/?q=…&type=…`). Seega saab otsingut lingina jagada ja brauseri tagasinupp töötab.

Proovimiseks: `phishing`, `õngitsus`, `ookull`, `krüpteeritud`, `198.51.100`, `C-104`, `e-post`.

### HTTP API

| Päring | Tähendus |
|---|---|
| `GET /api/findings` | Otsing. Parameetrid on järgmises tabelis. |
| `GET /api/findings/:id` | Üks leid ja `related` (sama olem teistes leidudes). Tundmatu id annab 404. |
| `GET /api/cases` | Juhtumid koos leidude arvu ja tüüpide jaotusega |
| `GET /api/types` | Leidude arv tüübi kaupa |
| `GET /api/quality` | Mida laadimisel parandati või märgistati |
| `GET /healthz` | Tervisekontroll |

`GET /api/findings` parameetrid (kõik on valikulised):

| Parameeter | Tähendus |
|---|---|
| `q` | Vabatekstiline otsing, kuni 200 märki |
| `type` | `ip`, `domain`, `email`, `wallet`, `handle` või `alias` |
| `case` | Juhtumi id, nt `C-104` |
| `from`, `to` | Vaatlusaja vahemik, nt `2026-09-10` |
| `sort` | `relevance`, `newest` või `oldest` |
| `limit`, `offset` | Lehitsemine. `limit` on 1–100, vaikimisi 20. |

Vastuses on `total`, `facets.types` (tulemuste arv tüübi kaupa) ja `items[]`. Iga tulemuse `highlights.entity`
ja `highlights.notes` on esiletõstetavate lõikude nihked kujul `[algus, lõpp)`.

Vead on kujul `{ "error": { "code", "message" } }` koos HTTP olekukoodiga 400 või 404. Vigane `limit`, tundmatu
`type` ja vigane kuupäev annavad arusaadava teate.

### MCP

Otspunkt on `POST /mcp`, protokolli versioon **2026-07-28**. Tööriistad:

| Tööriist | Argumendid | Tulemus |
|---|---|---|
| `search_findings` | `query`, `type`, `caseId`, `from`, `to`, `limit` (1–50, vaikimisi 10), `offset` | `total`, `results[]` |
| `get_finding` | `id` | `finding` ja `related` |
| `list_cases` | – | `cases[]` ja `unassignedFindings` |

Näidispäring (bash või Git Bash):

```sh
curl -s http://127.0.0.1:8080/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' -H 'Mcp-Name: search_findings' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
        "name":"search_findings","arguments":{"query":"phishing","type":"alias","limit":3},
        "_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28",
                 "io.modelcontextprotocol/clientCapabilities":{}}}}'
```

## Arhitektuur ja otsused

```
public/            veebiliides: HTML, üks ES-moodul ja CSS, ilma raamistikuta
src/normalize.js   toorkirje → ühtne kirje koos märgistega; andmekvaliteedi kokkuvõte
src/text.js        täpitähtede ühtlustamine, sõnestamine, tüvi, ET↔EN sõnastik, päringu parser
src/search.js      mälusisene indeks: filtrid, skoorimine, esiletõstu nihked, tüübiloendurid
src/api.js         JSON API marsruudid
src/mcp.js         MCP (2026-07-28) käitleja; ei tea HTTP-serverist midagi
src/server.js      http.createServer: staatilised failid, /api, /mcp, turvapäised
test/              node:test; testandmestik kordab päris andmete kõiki eripärasid
```

### Miks ilma sõltuvusteta

Node.js 22 sisaldab kõike vajalikku: HTTP-serverit, testiraamistikku (`node:test`) ja `fetch`-i. Raamistik ei
annaks siin juurde midagi peale tarneahela riski ja suurema konteineritõmmise. Hind: marsruutimine ja MCP
protokoll on kirjutatud käsitsi.

### Andmete hoidmine ja otsing: mälus, lineaarne läbivaatus

Umbes 1000 kirjet (286 KB) mahub mällu suure varuga. Päris andmetel ehitub indeks umbes 20 ms-ga ja päring
võtab alla 1 ms. Kaalusin kolme alternatiivi.

* **SQLite FTS5** (`node:sqlite`). Node.js 22-s on see moodul eksperimentaalne. Sõnastiku, tüved ja täpitähed
  peaks niikuinii ise tegema. IP-aadressi, e-posti aadressi ja rahakoti osalise vaste jaoks FTS ei sobi, sest
  `198.51.100` ei ole terve sõne.
* **Elasticsearch, Meilisearch jms.** Eraldi teenus on 1000 kirje jaoks liiga suur lahendus. Miljonite kirjete
  korral oleks see õige samm.
* **Pöördindeks.** Iga kirje sõned arvutatakse käivitusel ette, kuid päring vaatab ikkagi kõik kirjed läbi.
  1000 kirje korral on see lihtsam ja piisavalt kiire. Kui andmemaht kasvaks umbes 100 korda, oleks esimene samm
  pöördindeks märkmetele ja prefiksipuu olemitele. Liides (`FindingsIndex.search`) jääks samaks.

Kompromiss: andmed laaditakse käivitusel. Kui fail muutub, tuleb server taaskäivitada.

### Otsingu semantika

* Päring jagatakse tühikute kohalt otsisõnadeks. **Kõik** otsisõnad peavad leiduma (AND).
* Skoor on iga otsisõna parima välja skooride summa. Väljade järjekord: olem (täpne vaste > algus > sisaldub),
  juhtumi või leiu id, märkmed (täpne > algus > tüvi > sünonüüm), tüübi sõnad.
* **Kirjavahemärkidega otsisõna** (`198.51.100`, `C-104`, `a@b.test`) otsitakse alamsõnena. Nii leiab `198.51.100`
  kõik selle alamvõrgu IP-aadressid ja `C-104` selle juhtumi leiud.
* **Täpitähed.** `fold()` eemaldab täpimärgid ja säilitab sõne pikkuse. Seetõttu kehtivad lihtsustatud tekstist
  leitud nihked ka algtekstis ja esiletõst satub õigesse kohta. `ookull` leiab `Öökull`i.
* **Eesti ja inglise keel.**
  1. Lihtne "tüvi": sõna esimesed 5 tähte, kui sõnas on vähemalt 6 tähte. `domeeni` leiab `Domeen`i. Lisaks
     peavad sõnad erinema ainult lõpu poolest (lühema sõna kuni 2 viimast tähte). Muidu oleks `krüpteeritud`
     sama mis `krüptorahakott`.
  2. Väike ET↔EN sõnastik: `phishing` ↔ `õngitsus(kampaania)`, `encrypted` ↔ `šifreeritud`/`krüpteeritud`,
     `log` ↔ `žurnaal` jne.
  3. Tüübi sõnad on otsitavad: `rahakott` ja `krüptorahakott` leiavad rahakotid, `e-post` e-posti aadressid.

  Päris andmetel leiab `phishing` 127 kirjet: 63 ingliskeelse ja 64 eestikeelse märkmega.
* **Järjestus:** skoor, seejärel uuem enne, seejärel id. Tühja päringu korral uuemad enne.
* **Tüübiloendurid** arvestavad otsingut ja teisi filtreid, kuid mitte tüübifiltrit. Nii on tüüpi vahetamata
  näha, mitu tulemust oleks teise tüübiga.

### MCP: käsitsi kirjutatud, spetsifikatsiooni järgi

Revisjon **2026-07-28** erineb varasematest oluliselt. Protokoll on olekuta: **`initialize`-kätlust, seansse ja
GET-voogu ei ole**. Iga päring kannab protokolli versiooni ja kliendi võimekusi väljal `params._meta` ning kordab
neid päistes (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`). Tulemustes on `resultType: "complete"`.

Realiseerisin protokolli otse ja SDK-d ei kasutanud: SDK ei pruugi selle revisjoniga kooskõlas olla ja muid
sõltuvusi rakendusel ei ole. Realiseeritud ja testidega kaetud:

* Meetodid `server/discover`, `tools/list` ja `tools/call`. `tools/list` ja `server/discover` kannavad
  välju `ttlMs` ja `cacheScope`. `ping` on selles revisjonis eemaldatud ja saab vea `-32601` nagu iga tundmatu
  meetod.
* Vead:

  | Olukord | HTTP | JSON-RPC kood |
  |---|---|---|
  | puuduv või kehaga vastuolus päis | 400 | `-32020` |
  | toetamata protokolli versioon | 400 | `-32022`, vastuses toetatud versioonide loend |
  | puuduv `_meta` või tundmatu tööriist | 400 | `-32602` |
  | tundmatu meetod | 404 | `-32601` |
  | vigane JSON | 400 | `-32700` |

  Vana `initialize`-päring saab vea `-32020` koos teatega, mis nimetab toetatud versiooni.
* Teavitus (kehas ei ole `id`-d) saab vastuseks `202` ja tühja keha. `GET` ja `DELETE` saavad `405` koos päisega
  `Allow: POST`. Pakkpäring (massiiv) saab `400`.
* **`Origin`-päise kontroll** (kaitse DNS-i ümbersidumise ründe vastu). Kui `Origin` on olemas, peab see olema
  sama host või loendis `MCP_ALLOWED_ORIGINS`, muidu on vastus `403`. Päringud ilma `Origin`-päiseta (curl,
  serverid, enamik MCP kliente) pääsevad läbi. "Sama host" on usaldusväärne ainult koos `Host`-päise kontrolliga
  (vt [Turvalisus](#turvalisus-veebiliides-ja-api)): ümbersidumise korral on mõlemas päises ründaja nimi.
* Tööriista argumentide vead (vale tüüp, `limit` 500, tundmatu argument) on **tööriistavead** (`isError: true`),
  mitte protokollivead. Nii saab mudel vea parandada ja uuesti proovida.
* Vastus on alati JSON. SSE oleks lubatud, kuid seda ei ole vaja: kõik tööriistad on kiired ja ühekordsed.
  `subscriptions/listen` ja `listChanged` puuduvad (`listChanged: false`).
* Kõik tööriistad on märgitud `readOnlyHint: true`. Vastuses on `structuredContent`, selle tekstiks
  teisendatud koopia (tagasiühilduvuse jaoks) ja `outputSchema`.

**Viibasüst (*prompt injection*).** Märkmed on kolmandate isikute vabatekst. Andmetes on märkmeid, mis üritavad
anda tööriista kasutavale mudelile korraldusi. Rakendus neid ei filtreeri: filtrist on lihtne mööda pääseda ja
muudetud sisu kaotaks tõendina väärtuse. Selle asemel algab iga tööriistavastus märkusega, et järgnev on
ebausaldusväärne andmestik, mitte juhis. Lisaks on kõik tööriistad ainult lugemiseks, mis piirab võimalikku
kahju.

### Turvalisus (veebiliides ja API)

* Andmeväärtused lisatakse lehele alati tekstina (`textContent`), mitte kunagi `innerHTML`-iga. Esiletõstu
  `<mark>`-elemendid luuakse serveri antud nihete põhjal.
* CSP on `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'`.
  Seega ei käivituks ka `<script>`, mis mingil põhjusel lehele jõuaks.
* Allika link on klõpsatav ainult `http`- ja `https`-skeemi korral. Seda kontrollivad nii server kui ka
  veebiliides. Lingil on `rel="noopener noreferrer nofollow"`.
* **`Host`-päise kontroll** kõigil teedel (`/`, `/api`, `/mcp`). Server vastab ainult nimedele `localhost`,
  `127.0.0.1`, `[::1]` ja loendile `ALLOWED_HOSTS`; muu nimi saab `403`. See peatab DNS-i ümbersidumise ründe, kus
  võõras veebileht seob oma domeeni aadressiga `127.0.0.1` ja loeb kasutaja brauseri kaudu kohalikku teenust.
* Server kuulab vaikimisi ainult aadressil `127.0.0.1`. Võrku avamiseks tuleb `HOST` teadlikult määrata.
* Päringu teed ei töödelda regulaaravaldisega: lõpukaldkriipsud eemaldab tsükkel, mille tööaeg on lineaarne.
* Staatilisi faile jagatakse kindla loendi järgi, seega ei saa aadressiga failisüsteemis ringi liikuda.
  Päringu keha on piiratud 1 MB-ga, otsingu pikkus 200 märgiga.

## Andmed: eeldused ja kompromissid

Täielik tabel arvude ja näidetega: [docs/data-analysis.md](docs/data-analysis.md).

Põhimõte: **ühtegi kirjet ei visata ära ega parandata vaikides**. Parandus lisab kirjele märgise (väli `flags`) ja
algväärtus jääb alles (`typeRaw`, `observedAtRaw`, `entityRaw`, `sourceUrlRaw`, `rawId`). Kokkuvõtte annab
`GET /api/quality`.

Olulisemad otsused:

* **Kirjete arv** on 1032 (ülesandes "umbes 1000"). Fail on kujul `{ _meta, findings }`, mitte lihtne massiiv.
  Parser loeb mõlemat kuju.
* **Kaks id-d esineb kaks korda erineva sisuga** (`F-10401`, `F-10578`). Mõlemad kirjed säilivad, teine saab
  id-le lõpu `~2`.
* **Tüüp** määratakse olemi kuju järgi. 5 kirjel on silt vale, näiteks `ipv4` domeeni küljes. Sildi kirjapilt
  ühtlustatakse (`IP`, `Domain`, ` email `, `ALIAS`). Kasutajanime ja pseudonüümi ei saa kuju järgi eristada,
  seal usaldan silti.
* **Aeg.** Kolm vormingut (ISO `Z`-ga, ISO ajavööndi nihkega, epohhi millisekundid) teisendatakse UTC
  ISO-8601 kujule. Veebiliides näitab UTC aega. Ajavööndita aega käsitletaks UTC-na.
* **Juhtum.** Väärtused `" c-117"`, `["C-104","C-122"]` ja `null` ühtlustatakse massiiviks `caseIds[]`. Mitme
  juhtumiga leid kuulub mõlemasse. Juhtumita leid on "määramata". 43 toorväärtusest saab 40 juhtumit.
* **Kordused.** Sama olem esineb mitmes leius (85 olemit). Need jäävad eraldi vaatlusteks, detailvaade seob need
  omavahel.
* **Märkmed** puuduvad 7 kirjel. 6 märkmes on HTML või skript ja 4 märkmes tööriistale suunatud korraldus
  (vt viibasüst eespool). Märkmeid ei muudeta.
* **Allika link.** Lubatud on ainult `http(s)`. Linki skeemiga `javascript:` või `data:`, tühja ja skeemita linki
  klõpsatavaks ei tehta (skeemita lingile `https://` ette ei oletata). `utm_*` parameetrid eemaldatakse.

### Ebaselgused ülesandes ja minu eeldused

* **"Allikas ja tööriist".** Andmetes on ainult `sourceUrl`, tööriista välja ei ole. Allikas on seega `sourceUrl`.
* **"Juhtum, mille juurde leid kuulub"** on ainsuses, kuid ühel kirjel on kaks juhtumit. Toetan mitut.
* **Tüüpide loend** ülesandes (domeen, IP, e-post, kasutajanimi, pseudonüüm, krüptorahakott) ei kattu andmete
  siltidega: andmetes on ka `url`, mis ei ole tüüp. Kõik rahakotid on kujul `0x…` (EVM). Tunnen ära ka Bitcoini
  ja Troni aadressi kuju.
* **"Märkmete järgi otsimine eesti ja inglise keeles".** Keelte vahel tõlgib **sõnastik** (umbes 25 mõistet, mis
  märkmetes esinevad), mitte masintõlge. Sõnastik on piiratud. Uued mõisted tuleb lisada faili `src/text.js`.
* **MCP revisjon** on `2026-07-28`, nagu ülesanne nõuab, mitte varasem `initialize`-põhine voog. Vanu kliente
  rakendus **ei** toeta.
* **Keel.** Veebiliides on eesti keeles. API ja MCP väljad ning veateated on inglise keeles, sest MCP
  kasutaja on mudel või tööriist.

## Piirangud ja mida ma ei teinud

* **Autentimine puudub.** Teenus on mõeldud kohalikuks või sisevõrgu kasutuseks ja kuulab vaikimisi ainult
  kohalikul aadressil (`HOST`). Avalikuks kasutuseks tuleb ette panna autentimisega pöördproksi või lisada MCP autoriseerimine
  (spetsifikatsiooni peatükk *Authorization*).
* **Päringute sageduspiirang puudub.** Iga otsing vaatab läbi kõik kirjed (alla 1 ms), seega kohalikus kasutuses
  see probleem ei ole. Avalikus võrgus peab piirangu seadma pöördproksi.
* **Püsivus puudub.** Andmestik on ainult lugemiseks ja laaditakse käivitusel.
* **Eesti keele tüvestamine on ligikaudne.** Viietäheline algus annab ka juhuslikke kokkulangevusi. Ühe leidsin
  päris andmetel: `krüpteeritud` tagastas kõik 184 rahakotti, sest jagab tüve sõnaga `krüptorahakott`. Seepärast
  nõuab `sameWord()` (`src/text.js`) lisaks tüvele, et sõnad erineksid ainult lõpu poolest. See on endiselt
  heuristika: `kasutajanimi` leiab ka märkmed sõnaga "kasutaja". Morfoloogiateek annaks täpsema tulemuse, kuid
  tooks sõltuvuse ja suurema konteineritõmmise.
* **Turvaskann jäi pooleli.** Agentidega tehtud turvaülevaatus katkes enne lõppraportit. Selle kolm kinnitatud
  leidu on parandatud (vaikimisi kuulamine kõigil liidestel, `Host`-päise kontrolli puudumine, ruutkeerukusega
  regulaaravaldis). Madala raskusega kandidaadid jäid hindamata, näiteks ühenduste arvu piirangu puudumine ja
  lingist pärit teksti kuvamine veakastis (ainult tekstina, HTML-i ei käivitata).
* **Veebiliides on ainult tumedas kujunduses.** Taustapilt (`public/bg.webp`, 150 KB) tuleb samast serverist, seega
  CSP (`img-src 'self'`) ei muutunud. Heledat teemat ei ole.
* **Veebiliidesel ei ole automaatteste.** See on kontrollitud käsitsi brauseris. API, otsing, normaliseerimine ja
  MCP on testidega kaetud (`npm test`).
* MCP-s puuduvad `resources`, `prompts`, `subscriptions/listen` ja SSE-vastused. Ülesanne neid ei nõua.
