#!/usr/bin/env node
// Rauchtest für die Web-App: baut nichts selbst, sondern öffnet site/index.html
// (vorher `bash tools/build-pages.sh` ausführen) und spielt die wichtigsten Abläufe durch.
// Läuft lokal und im Pull Request (.github/workflows/test.yml).
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const page_url = 'file://' + path.join(root, 'site', 'index.html');
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };

(async () => {
  // 1. Android-Assets müssen zum Quelltext passen.
  const src = fs.readFileSync(path.join(root, 'web/app.html'), 'utf8');
  const asset = fs.readFileSync(path.join(root, 'app/src/main/assets/index.html'), 'utf8');
  ok(asset.includes(src), 'app/src/main/assets/index.html ist aktuell (sonst: bash tools/build-web.sh)');

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error' && !/net::|Failed to load resource/.test(m.text())) errs.push(m.text()); });
  const tab = t => p.click(`nav button[data-t="${t}"]`);
  const st = () => p.evaluate(() => window.__kd._test.state());

  await p.goto(page_url);
  for (const t of ['kana', 'words', 'more', 'home']) await tab(t);
  ok(errs.length === 0, 'alle vier Tabs öffnen ohne Fehler');

  // 2. Daten sind in sich stimmig.
  const data = await p.evaluate(() => {
    const T = window.__kd._test, kana = /^[぀-ヿ　-〿！？、。!?\s]+$/, bad = [];
    Object.keys(T.SENT).forEach(id => { if (!T.itemById(id)) bad.push('SENT ' + id); if (!kana.test(T.SENT[id][1])) bad.push('SENT kana ' + id); });
    T.SIM.forEach(g => g[0].split('').forEach(c => { if (!T.MH[c] && !T.MK[c]) bad.push('SIM ' + c); }));
    T.DLG.forEach(d => { d.lines.forEach((l, i) => { if (!kana.test(l[2])) bad.push('DLG kana ' + d.id + ':' + i); if (!/^[AB]$/.test(l[0])) bad.push('DLG who ' + d.id); });
      d.q.forEach(q => { if (!(q[2] < q[1].length)) bad.push('DLG q ' + d.id); }); });
    return bad;
  });
  ok(data.length === 0, 'Beispielsätze, ähnliche Zeichen und Dialoge sind stimmig ' + data.join(', '));

  // 3. Nichts wird abgefragt, was noch nicht gelernt wurde.
  ok(await p.isDisabled('[data-a="review"]'), 'Repetition ist gesperrt, solange nichts gelernt wurde');
  ok(await p.isDisabled('[data-a="quiz"]'), 'Kana-Quiz ist gesperrt, solange keine Reihe gelernt wurde');
  ok(await p.isDisabled('[data-a="kcards"]'), 'Kana-Kärtchen sind gesperrt, solange keine Reihe gelernt wurde');

  // 4. Neue Karten: erst kennenlernen, dann abrufen.
  await p.click('[data-a="learn"]');
  for (let i = 0; i < 5; i++) await p.click('[data-a="learnnext"]');
  ok((await p.textContent('.stage h3')).includes('Repetition'), 'nach dem Kennenlernen folgt der Abruf');
  ok(Object.keys((await st()).cards).length === 5, 'fünf Karten sind angelegt');
  await p.click('[data-a="show"]'); await p.click('[data-a="grade"][data-g="2"]');
  const before = await p.evaluate(() => JSON.stringify(window.__kd._test.state().cards));
  await p.click('[data-a="undograde"]');
  ok((await p.textContent('.stage')).includes('4 offen') === false && await p.locator('[data-a="grade"]').count() === 3 && JSON.stringify(Object.values((await p.evaluate(() => window.__kd._test.state().cards))).map(c => c.b)) !== JSON.stringify(Object.values(JSON.parse(before)).map(c => c.b)), '↩ nimmt die letzte Bewertung zurück');
  await p.click('[data-a="grade"][data-g="1"]');
  for (let i = 0; i < 4; i++) { await p.click('[data-a="show"]'); await p.click('[data-a="grade"][data-g="1"]'); }
  ok((await p.textContent('.stage h2')).includes('erledigt'), 'Repetition endet sauber');
  await p.click('[data-a="closestage"]');
  ok(await p.isDisabled('[data-a="review"]'), 'danach ist heute nichts mehr fällig');

  // 5. Kana: Lektion, Kurztest, Kärtchen, ähnliche Zeichen.
  await tab('kana');
  ok(await p.isDisabled('[data-a="simdrill"]'), 'ähnliche Zeichen sind vor der ersten Lektion gesperrt');
  await p.click('[data-a="lesson"][data-r="a"]');
  await p.click('[data-a="ltrace"]');
  ok(await p.locator('canvas[data-trace]').count() === 1, 'Nachfahr-Feld erscheint in der Lektion');
  await p.click('.cfb[data-g="あお"]');
  ok((await p.textContent('.mnemo')).includes('Unterschied'), 'Lektion: Verwechsel-Knopf öffnet den Vergleich');
  await p.click('[data-a="closestage"]');
  ok(await p.locator('[data-a="lnext"]').count() >= 1, 'Schliessen führt zurück in die Lektion');
  for (let i = 0; i < 5; i++) await p.click('[data-a="lnext"]');
  for (let i = 0; i < 8; i++) { await p.click('.opt >> nth=0'); await p.click('[data-a="qnext"]'); }
  await p.click('[data-a="closestage"]');
  ok((await st()).learned.h.includes('a'), 'die Vokal-Reihe gilt als gelernt');
  await p.click('[data-a="kcards"]:not([data-rev])');
  await p.click('[data-a="kcshow"]'); await p.click('[data-a="kcgrade"][data-g="1"]');
  ok(await p.locator('.sq.big').count() === 1, 'Kärtchen: nächste Karte erscheint');
  await p.click('[data-a="closestage"]');
  await p.click('[data-a="kcards"][data-rev]');
  await p.click('[data-a="kcshow"]');
  ok(await p.locator('.tr.ghost').count() === 1, 'Kärtchen schreiben: Vorlage erscheint zum Vergleichen');
  ok(await p.locator('[data-a="closestage"]').count() === 1, 'Kärtchen schreiben: Schliessen bleibt erreichbar');
  await p.click('[data-a="kcgrade"][data-g="0"]');
  await p.click('[data-a="closestage"]');
  await p.click('[data-a="sel"][data-c="あ"]');
  await p.click('.detail .cfb[data-g="あお"]');
  ok((await p.textContent('.stage .mnemo')).includes('Unterschied'), 'Kana-Detail: Verwechsel-Knopf öffnet den Vergleich');
  await p.click('[data-a="closestage"]');
  ok(await p.locator('.detail .cfb[data-g="あお"]').count() === 1, 'Schliessen führt zurück zum gewählten Zeichen');
  p.once('dialog', d => d.accept('Mein *a*-Anker'));
  await p.click('.detail [data-a="mnnew"][data-c="あ"]');
  ok((await p.textContent('.detail')).includes('Mein a-Anker'), 'Web-App: eigene Eselsbrücke ersetzt die mitgelieferte');
  await p.click('.detail [data-a="mnreset"][data-c="あ"]');
  ok(!(await p.textContent('.detail')).includes('Mein a-Anker'), 'Original-Eselsbrücke lässt sich zurückholen');
  await p.click('[data-a="sim"][data-g="あお"]');
  ok((await p.textContent('.mnemo')).includes('Unterschied'), 'ähnliche Zeichen zeigen den Unterschied');
  await p.click('[data-a="simdrill"][data-g="あお"]');
  ok(await p.locator('.opt').count() === 2, 'Übung fragt nur die Zeichen der Gruppe ab');
  await p.click('.opt >> nth=0'); await p.click('[data-a="qnext"]');
  await p.click('[data-a="closestage"]');

  // 5b. Kana-Repetition: nach der Lektion morgen fällig, dann auf «Heute» abrufbar.
  ok(await p.evaluate(() => { const s = window.__kd._test.state(); return ['あ','い','う','え','お'].every(c => s.kana[c] && s.kana[c].d > 0) && window.__kd._test.kanaDue().every(c => s.kana[c].s === 0); }), 'nach der Lektion haben alle Kana einen Termin; sofort fällig sind nur verpasste');
  await p.evaluate(() => { const s = window.__kd._test.state(); Object.values(s.kana).forEach(k => { k.d = 1; }); });
  await tab('home');
  await p.click('[data-a="kdue"]');
  ok((await p.textContent('.stage h3')).includes('Kana-Repetition'), 'fällige Kana lassen sich auf «Heute» repetieren');
  await p.click('[data-a="kcshow"]'); await p.click('[data-a="kcgrade"][data-g="1"]');
  ok(await p.evaluate(() => Object.values(window.__kd._test.state().kana).some(k => k.d > Date.now() + 36e5)), 'gewusstes Kana wird später wieder fällig');
  await p.click('[data-a="closestage"]');

  // 5c. Fortschritt: Protokoll, Diagramme, schwächste Kana.
  await tab('home');
  ok(await p.locator('#prog .bars').count() === 2, 'Fortschritt zeigt Verlauf und Vorschau');
  ok(await p.evaluate(() => { const l = window.__kd._test.state().log; const e = Object.values(l)[0]; return e && e.w >= 5 && e.r >= 5 && e.k > 0; }), 'Tagesprotokoll zählt Wörter, Wiederholungen und Kana');
  if (await p.locator('[data-a="weak"]').count()) { await p.click('[data-a="weak"]'); ok((await p.textContent('.stage h3')).includes('Schwächste Kana'), 'schwächste Kana lassen sich üben'); await p.click('[data-a="closestage"]'); }

  // 5d. Grammatik-Hinweise an Sätzen.
  ok(await p.evaluate(() => { const P = window.__kd._test.particles, g = r => P(r).map(x => x[0]).join(); return g('Eigo no menyū wa arimasu ka?') === 'no,wa,ka' && g('Kore o onegaishimasu') === 'o' && g('Konnichiwa') === '' && g('Sō desu ka') === 'ka'; }), 'Partikeln werden in Sätzen erkannt');
  await tab('words'); await p.click('[data-a="open"][data-p="rest"]');
  ok((await p.locator('.gram').count()) > 3, 'Pakete zeigen Grammatik-Hinweise an Sätzen');
  await tab('more'); await p.click('[data-a="set"][data-k="gram"][data-v="0"]');
  await tab('words'); await p.click('[data-a="open"][data-p="rest"]');
  ok((await p.locator('.gram').count()) === 0, 'Einstellung Grammatik aus blendet die Hinweise aus');
  await tab('more'); await p.click('[data-a="set"][data-k="gram"][data-v="1"]');
  // 5d2. Eselsbrücke für ein einzelnes Wort aus einem Satz (Web-App: selbst schreiben, entfernen mit Rückgängig).
  await tab('words'); await p.click('[data-a="open"][data-p="shop"]');
  ok(await p.locator('.wmn [data-a="wmn"][data-w="ikura"]').count() === 1, 'Wortweise Eselsbrücke: Wörter des Satzes sind wählbar');
  p.once('dialog', d => d.accept('*Iku ra*? Wie viel kostet der Lachs-Rogen?'));
  await p.click('.wmn > summary >> nth=0');
  await p.click('.wmn [data-a="wmn"][data-w="ikura"] >> nth=0');
  ok((await p.textContent('#main')).includes('Wie viel kostet der Lachs-Rogen?'), 'Web-App: eigene Eselsbrücke für ein Wort erscheint am Eintrag');
  ok(await p.evaluate(() => window.__kd._test.state().mn['w:ikura|de'].x.includes('Lachs')), 'Wort-Eselsbrücke gespeichert (für alle Einträge mit dem Wort)');
  await p.click('.wmn [data-a="wmndel"][data-w="ikura"] >> nth=0');
  ok(!(await p.textContent('#main')).includes('Lachs-Rogen') && await p.evaluate(() => { const e = window.__kd._test.state().mn['w:ikura|de']; return e.x === '' && e.t > 0; }), 'Wort-Eselsbrücke entfernt, mit Löschmarke für die Synchronisation');
  await p.click('#toast [data-a="undo"]');
  ok((await p.textContent('#main')).includes('Lachs-Rogen'), 'Entfernen lässt sich rückgängig machen');
  await p.click('[data-a="closepack"]');

  // 5e. Suche: Rōmaji ohne Makron, Kana, Bedeutung, Kana-Zeichen, Dialoge.
  const sr = await p.evaluate(() => { const S = window.__kd._test.searchAll, top = q => { const r = S(q); return r.words[0] ? r.words[0].it.r : ''; };
    return [top('arigato'), top('ありがとう'), top('トイレ'), top('Wasser'), S('shi').kana.join(), S('し').kana.join(), S('Umeda').lines.length > 0, S('xyzq').n]; });
  ok(sr[0] === 'Arigatō gozaimasu' && sr[1] === 'Arigatō gozaimasu' && sr[2] === 'Toire wa doko desu ka?' || sr[2] === 'toire', 'Suche findet Rōmaji ohne Makron und Kana ' + sr.slice(0, 3).join(' | '));
  ok(/mizu/i.test(sr[3]) && sr[4] === 'し' && sr[5] === 'し' && sr[6] && sr[7] === 0, 'Suche findet Bedeutung, Kana-Zeichen und Dialogzeilen ' + sr.slice(3).join(' | '));
  await tab('words'); await p.fill('#sq', 'kippu');
  ok((await p.textContent('#sres')).includes('きっぷ'), 'Suchfeld zeigt Treffer beim Tippen');
  await p.click('#sres [data-a="open"] >> nth=0');
  ok((await p.textContent('#main')).includes('← Pakete'), 'Treffer öffnet das Paket');
  await p.click('[data-a="closepack"]'); await p.fill('#sq', '');

  // 5f. Texte prüfen (#18): Export, Melden, Einstellungen.
  const tr = await p.evaluate(() => { const T = window.__kd._test, rows = T.textRows(), csv = T.exportCsv(rows), txt = T.exportText(rows);
    return [rows.length, rows.every(r => r.id && r.k && r.de && r.en), new Set(rows.map(r => r.id)).size === rows.length, csv.split('\r\n').length === rows.length + 1, txt.includes('[basis:0]')]; });
  ok(tr[0] > 300 && tr[1] && tr[2] && tr[3] && tr[4], 'Export: alle Texte mit Kana, Deutsch und Englisch, eindeutige IDs (' + tr[0] + ')');
  await tab('words'); await p.click('[data-a="open"][data-p="rest"]');
  await p.click('[data-a="rep"][data-id="rest:0"]');
  ok((await p.inputValue('#cr-t')).includes('Futari desu') && (await p.inputValue('#cr-b')).includes('ID: rest:0'), '📝 öffnet die Meldung vorausgefüllt');
  await p.fill('#cr-t', ''); await p.fill('#cr-b', '');
  await p.click('[data-a="set"][data-k="rept"][data-v="0"]');
  await tab('words'); await p.click('[data-a="open"][data-p="rest"]');
  ok(await p.locator('[data-a="rep"]').count() === 0, 'Einstellung «Texte melden» aus blendet 📝 aus');
  await tab('more'); await p.click('[data-a="set"][data-k="rept"][data-v="1"]');
  ok(await p.locator('#exp [data-a="expcsv"]').count() === 1, 'Export-Abschnitt unter «Mehr»');

  // 6. Hör-Dialog: alle vier Schritte.
  await tab('words');
  await p.click('[data-a="dlgopen"][data-d="d-weg"]');
  for (let step = 1; step <= 4; step++) {
    await p.click('[data-a="dlgnext"]');
    for (let i = 0; i < 6; i++) {
      if (step === 4) await p.click('[data-a="dlgrev"]');
      await p.click('[data-a="dlgnext"]');
    }
    if (step === 1) for (let q = 0; q < 2; q++) { await p.click('[data-a="dlgq"] >> nth=0'); await p.click('[data-a="dlgqnext"]'); }
    if (step < 4) await p.click(`.stage > .row [data-a="dlgstep"][data-v="${step + 1}"]`);
  }
  ok((await st()).dlg['d-weg'] === 4, 'Dialog: alle vier Schritte lassen sich durchspielen');
  await p.click('[data-a="closestage"]');

  // 6b. Eigene Wörter aus einer Claude-Antwort übernehmen.
  await tab('words');
  await p.evaluate(() => { document.querySelector('#w-in').closest('details').open = true; });
  await p.fill('#w-in', '{"items":[{"r":"kasa","k":"かさ","d":"Regenschirm","n":"Eselsbrücke: Die Kasse ist nass.","s":{"r":"Kasa wa arimasu ka?","k":"かさはありますか","d":"Haben Sie einen Schirm?"}}]}');
  await p.click('[data-a="win"]');
  ok((await p.textContent('#main')).includes('Regenschirm') && (await p.textContent('#main')).includes('Kasa wa arimasu ka?'), 'eigenes Wort mit Eselsbrücke und Satz landet in «Meine Wörter»');
  await p.click('[data-a="delitem"]');
  ok(!(await p.textContent('#main')).includes('Regenschirm'), 'eigenes Wort gelöscht');
  await p.click('#toast [data-a="undo"]');
  ok((await p.textContent('#main')).includes('Regenschirm'), 'Löschen lässt sich rückgängig machen');

  // 6c. Einstellungen wirken.
  await tab('more');
  await p.click('[data-a="set"][data-k="kansai"][data-v="0"]');
  await p.click('[data-a="set"][data-k="draw"][data-v="0"]');
  await p.click('[data-a="set"][data-k="laut"][data-v="0"]');
  await p.click('[data-a="set"][data-k="newn"][data-v="3"]');
  await tab('words');
  ok(await p.locator('[data-d="d-osaka"]').count() === 0, 'Einstellung Kansai aus: Osaka-Dialog verschwindet');
  await p.click('[data-a="open"][data-p="basis"]');
  ok(!(await p.textContent('#main')).includes('Ōkini') && !(await p.textContent('#main')).includes('≈'), 'Kansai aus: «Ōkini» fehlt; Lesehilfe aus: kein «≈»');
  ok((await p.textContent('[data-a="learn"]')).includes('3 neue'), 'Einstellung: 3 neue Karten pro Portion');
  await tab('kana');
  ok(await p.locator('[data-a="kcards"][data-rev]').count() === 0, 'Zeichnen aus: «Kärtchen: schreiben» verschwindet');
  await tab('more');
  for (const [k, v] of [['kansai', 1], ['draw', 1], ['laut', 1], ['newn', 5]]) await p.click(`[data-a="set"][data-k="${k}"][data-v="${v}"]`);

  // 7. Zusammenführen zweier Geräte.
  const merged = await p.evaluate(() => {
    const T = window.__kd._test, a = JSON.parse(JSON.stringify(T.state())), b = JSON.parse(JSON.stringify(a));
    a.cards.x = { b: 1, d: 1, t: 100 }; b.cards.x = { b: 3, d: 9, t: 200 };
    a.cards.y = { b: 2, d: 1, t: 300 }; b.cards.y = { b: 0, d: 9, t: 250 };
    b.learned.k = ['ka']; b.packs = [{ id: 'cz', title: 'B', items: [{ id: 'i1', r: 'a', k: 'あ', d: 'x' }], at: 5 }];
    a.packs = [{ id: 'gone', title: 'A', items: [], at: 5 }]; b.del = { 'p:gone': 50 };
    const m = T.mergeState(a, b);
    return [m.cards.x.b, m.cards.y.b, m.learned.k.join(), m.learned.h.join(), m.packs.map(x => x.id).join()];
  });
  ok(merged.join('|') === '3|2|ka|a|cz', 'Zusammenführen: neuerer Stand gewinnt pro Karte, Gelöschtes bleibt gelöscht');

  // 7a. Wechsel zur anderen Fassung (Web-App → Claude-Artefakt; im Artefakt umgekehrt).
  await tab('home');
  ok((await p.getAttribute('header a.ico', 'href')) === 'https://claude.ai/artifact/5DJdjgHBiwiwrCAFCydnFx', 'Heute: Knopf öffnet das Claude-Artefakt');
  await tab('more');
  ok((await p.getAttribute('#other a.btn', 'target')) === '_blank', 'Mehr: Abschnitt «Auch in Claude» mit Link');
  for (const t of ['kana', 'words', 'more']) { await tab(t); ok(await p.locator('header a.ico[href*="claude.ai/artifact/"]').count() === 1, 'Wechsel-Knopf oben auf ' + t); }
  await tab('more');

  ok((await p.getAttribute('#cr a[href*="claude.ai/code/session_"]', 'target')) === '_blank', 'Mehr: Knopf zum Entwicklungs-Chat');

  // 7b. Eigene Wörter gehen nicht verloren.
  const own = () => p.evaluate(() => window.__kd._test.ownCount(window.__kd._test.state().packs));
  const ownBefore = await own();
  ok(ownBefore >= 1, 'es gibt eigene Wörter (' + ownBefore + ')');
  // a) Hauptspeicher kaputt oder leer: beim Start aus der zweiten Kopie zurückholen
  await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('kanadojo.v1')); s.packs = []; localStorage.setItem('kanadojo.v1', JSON.stringify(s)); });
  await p.reload();
  ok(await own() === ownBefore, 'leerer Hauptspeicher: eigene Wörter beim Start zurückgeholt');
  // b) Sicherung ohne eigene Wörter einspielen: eigene Wörter bleiben
  await tab('more'); await p.click('[data-a="restore"]');
  await p.fill('#bk', JSON.stringify({ v: 1, cards: {}, packs: [] })); await p.click('[data-a="dorestore"]');
  ok(await own() === ownBefore, 'ältere Sicherung einspielen: eigene Wörter bleiben');
  // c) Bewusst löschen bleibt gelöscht, lässt sich aber aus älteren Ständen zurückholen
  await tab('words'); await p.click('[data-a="open"][data-p="mine"]');
  await p.click('[data-a="delitem"]'); await p.reload();
  ok(await own() === ownBefore - 1, 'bewusst gelöschtes Wort bleibt gelöscht');
  await tab('more'); await p.evaluate(() => document.querySelectorAll('#vocab details').forEach(d => d.open = true));
  await p.click('[data-a="vsnap"] >> nth=0');
  ok(await own() === ownBefore, 'aus älterem Stand zurückgeholt');
  // d) Export und Import (Import fügt nur hinzu)
  await p.evaluate(() => document.querySelector('#vocab details').open = true);
  await p.fill('#v-in', JSON.stringify({ kind: 'kana-dojo-vocab', packs: [{ id: 'mine', title: 'Meine Wörter', items: [{ id: 'imp1', r: 'tsukue', k: 'つくえ', d: 'Tisch', n: '' }] }] }));
  await p.click('[data-a="vimport"]');
  ok(await own() === ownBefore + 1, 'Import fügt hinzu, ohne Bestehendes zu löschen');
  ok(await p.locator('#rel .rel').count() >= 4, 'Versionshinweise unter «Mehr»');

  // 8. Englisch: Daten vollständig, keine deutschen Reste auf den Hauptseiten.
  const enData = await p.evaluate(() => {
    const T = window.__kd._test, E = T.EN_DATA, D = T.DE, bad = [];
    Object.keys(D.MH).forEach(k => { if (!E.mh[k]) bad.push('mh ' + k); });
    Object.keys(D.MK).forEach(k => { if (!E.mk[k]) bad.push('mk ' + k); });
    Object.keys(D.BR).forEach(k => { if (!E.br[k]) bad.push('br ' + k); });
    D.SIM.forEach(g => { if (!E.sim[g[0]]) bad.push('sim ' + g[0]); });
    D.CULT.forEach(n => { if (!E.cult[n.id]) bad.push('cult ' + n.id); });
    Object.keys(D.SENT).forEach(k => { if (!E.sent[k]) bad.push('sent ' + k); });
    D.BUILTIN.forEach(pk => { const x = E.packs[pk.id]; if (!x || x[2].length !== pk.items.length) bad.push('pack ' + pk.id); });
    D.DLG.forEach(d => { const x = E.dlg[d.id]; if (!x || x.d.length !== d.lines.length || x.q.length !== d.q.length) bad.push('dlg ' + d.id); });
    return bad;
  });
  ok(enData.length === 0, 'englische Inhalte sind vollständig ' + enData.join(', '));
  await tab('more');
  await p.click('[data-a="set"][data-k="lang"][data-v="en"]');
  const german = /[äöüßÄÖÜ]|\b(und|der|die|das|nicht|ist|mit|auf|eine?|noch|nur|wird|sind|für|bitte|Karten?|Paket|Schritt|von|du|dir|gelernt|zuerst|oder|Lernstand)\b/;
  const leftovers = [];
  const scan = async where => { const t = await p.evaluate(() => { const o = []; const w = document.createTreeWalker(document.querySelector('#main'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.parentNode.nodeName !== 'TEXTAREA') o.push(n.nodeValue.trim()); document.querySelectorAll('#nav button').forEach(b => o.push(b.textContent)); return o; });
    t.filter(x => x && !x.startsWith('≈') && german.test(x) && !/Eselsbrücke: Die Kasse|Haben Sie|Regenschirm/.test(x)).forEach(x => leftovers.push(where + ': ' + x)); };
  for (const t of ['home', 'kana', 'words', 'more']) { await tab(t); await scan(t); }
  await tab('words'); await p.click('[data-a="open"][data-p="veg"]'); await scan('pack');
  await tab('home'); await p.click('[data-a="learn"]'); await scan('learn'); await p.click('[data-a="closestage"]');
  await tab('kana'); await p.click('[data-a="sim"][data-g="あお"]'); await scan('sim'); await p.click('[data-a="closestage"]');
  await tab('words'); await p.click('[data-a="dlgopen"][data-d="d-rest"]'); await p.click('[data-a="dlgstep"][data-v="2"]'); await p.click('[data-a="dlgnext"]'); await scan('dialog'); await p.click('[data-a="closestage"]');
  ok(leftovers.length === 0, 'Englisch: keine deutschen Reste ' + leftovers.slice(0, 5).join(' | '));
  ok((await p.textContent('nav')).includes('Today'), 'Englisch: Navigation übersetzt');
  await tab('more');
  ok((await p.textContent('[data-notr]')).includes('Deutsch'), 'Englisch: Sprachwahl zeigt «Deutsch» unübersetzt');
  await tab('more'); await p.click('[data-a="set"][data-k="lang"][data-v="de"]');
  ok((await p.textContent('nav')).includes('Heute'), 'zurück auf Deutsch');

  ok(errs.length === 0, 'keine Konsolenfehler im ganzen Durchlauf ' + errs.join(' | '));

  // 9. Im Claude-Artefakt: Repo-Datei über den GitHub-Connector (simuliert) und Verbindungstest.
  const actx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await actx.addInitScript(() => {
    const hex = () => Array.from({ length: 40 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    const F = window.__ghFile = { text: null, sha: '', calls: [] };
    const mcp = { listTools: () => Promise.resolve({ servers: [{ server: 'GitHub', authStatus: 'unknown', tools: [{ name: 'get_file_contents' }, { name: 'create_or_update_file' }] }] }),
      callTool: (srv, tool, a) => { F.calls.push(tool + ':' + a.owner + '/' + a.repo + '/' + a.path);
        if (tool === 'get_file_contents') return F.text == null ? Promise.reject({ code: 'tool_error', message: 'failed to get file: 404 Not Found' })
          : Promise.resolve({ content: [{ type: 'text', text: 'successfully downloaded text file (SHA: ' + F.sha + ')' }, { type: 'resource', resource: { uri: 'repo://x', text: F.text } }] });
        if (tool === 'create_or_update_file') { if ((F.text != null) && a.sha !== F.sha) return Promise.reject({ code: 'tool_error', message: '409 sha mismatch' });
          F.text = a.content; F.sha = hex(); return Promise.resolve({ content: [{ type: 'text', text: 'ok' }] }); }
        return Promise.reject({ code: 'not_in_manifest' }); } };
    const smp = (input) => Promise.resolve({ text: /Hiragana|hiragana/.test(input) ? '«Ein *A*nker aus Claude.»' : /Wort «ikura»/.test(input) ? '«(wie viel): *Iku ra*-Rogen ist teuer.»' : 'x' });
    smp.json = () => Promise.reject({ code: 'x' });
    window.claude = { use: n => Promise.resolve(n === 'mcp' ? mcp : n === 'sample' ? smp : null) };
  });
  await actx.route('https://api.github.com/**', r => r.abort());
  const ap = await actx.newPage();
  ap.on('pageerror', e => errs.push('artefakt: ' + e.message));
  await ap.goto(page_url); await ap.click('nav button[data-t="more"]');
  ok(await ap.locator('#sync-r').count() === 1 && await ap.locator('#sync-t').count() === 0, 'Artefakt: Repo-Datei über Connector, ohne Token');
  await ap.fill('#sync-r', 'https://github.com/me/kd-daten'); await ap.click('[data-a="syncon"]');
  await ap.waitForSelector('text=Zuletzt synchronisiert');
  const f1 = await ap.evaluate(() => ({ t: window.__ghFile.text, c: window.__ghFile.calls.join() }));
  const j1 = JSON.parse(f1.t || '{}');
  ok(j1.v === 1 && f1.c.includes('create_or_update_file:me/kd-daten/kanadojo-sync.json'), 'Artefakt: Lernstand als Datei ins Repo geschrieben');
  await ap.evaluate(() => { const F = window.__ghFile, d = JSON.parse(F.text); d.cards['zz:remote'] = { b: 2, d: 1, t: Date.now() + 1000 }; F.text = JSON.stringify(d); F.sha = 'f'.repeat(40); });
  await ap.click('[data-a="syncnow"]'); await ap.waitForFunction(() => window.__kd._test.state().cards['zz:remote']);
  ok(await ap.evaluate(() => JSON.parse(window.__ghFile.text).cards['zz:remote'].b === 2), 'Artefakt: Änderung aus der Datei übernommen und zurückgeschrieben');
  await ap.evaluate(() => document.querySelectorAll('details').forEach(d => d.open = true));
  await ap.click('[data-a="ghtest"]'); await ap.waitForSelector('text=GitHub direkt nicht erreichbar');
  ok(await ap.locator('text=GitHub-Connector erreichbar').count() === 1, 'Artefakt: Verbindungstest meldet Connector');
  await ap.click('nav button[data-t="kana"]'); await ap.click('[data-a="sel"][data-c="あ"]');
  await ap.click('.detail [data-a="mnnew"][data-c="あ"]'); await ap.waitForSelector('.detail >> text=Ein Anker aus Claude.');
  ok(await ap.evaluate(() => window.__kd._test.state().mn['あ|de'].x === 'Ein *A*nker aus Claude.'), 'Artefakt: Claude erstellt eine neue Eselsbrücke (gespeichert, ohne Anführungszeichen)');
  await ap.click('nav button[data-t="words"]'); await ap.click('[data-a="open"][data-p="shop"]');
  await ap.click('.wmn > summary >> nth=0'); await ap.click('.wmn [data-a="wmn"][data-w="ikura"] >> nth=0'); await ap.waitForSelector('.wmn >> text=ist teuer.');
  ok(await ap.evaluate(() => window.__kd._test.state().mn['w:ikura|de'].x === '(wie viel): *Iku ra*-Rogen ist teuer.'), 'Artefakt: Claude erstellt eine Eselsbrücke für das gewählte Wort');
  await actx.close();

  // 10. Web-App: Repo-Datei über Token (GitHub-API simuliert), gleiche Datei wie im Artefakt.
  const wctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const W = { content: null, sha: '', puts: 0, auth: '' };
  await wctx.route('https://api.github.com/repos/me/kd-daten/contents/kanadojo-sync.json', async r => {
    W.auth = r.request().headers()['authorization'] || '';
    if (r.request().method() === 'GET') return W.content == null ? r.fulfill({ status: 404, body: '{}' }) : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sha: W.sha, content: W.content }) });
    const b = JSON.parse(r.request().postData()); W.content = b.content; W.sha = 'a' + W.puts; W.puts++;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ content: { sha: W.sha } }) });
  });
  const wp = await wctx.newPage();
  wp.on('pageerror', e => errs.push('repo: ' + e.message));
  await wp.goto(page_url); await wp.click('nav button[data-t="more"]');
  await wp.click('[data-a="syncmode"][data-v="repo"]');
  await wp.fill('#sync-r', 'me/kd-daten'); await wp.fill('#sync-t', 'github_pat_0123456789abcdefghij');
  await wp.click('[data-a="syncon"]'); await wp.waitForSelector('text=Zuletzt synchronisiert');
  const wj = JSON.parse(Buffer.from(W.content || '', 'base64').toString('utf8') || '{}');
  ok(W.puts === 1 && wj.v === 1 && W.auth === 'Bearer github_pat_0123456789abcdefghij', 'Web-App: Repo-Datei mit Token geschrieben (UTF-8, Base64)');
  await wctx.close();
  ok(errs.length === 0, 'keine Fehler im Artefakt-Test ' + errs.join(' | '));
  await browser.close();
  console.log(failed ? `\n${failed} Prüfung(en) fehlgeschlagen` : '\nAlle Prüfungen bestanden');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
