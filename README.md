# publish-check

*Release checks for software, run by AI subagents against researched checklists – with a live control room. (German UI)*

Ein Plugin für [Claude Code](https://docs.claude.com/en/docs/claude-code), das Software vor der Veröffentlichung prüft. Je Prüfbereich gibt es eine feste Checkliste mit Quellen. Ein Subagent prüft das Projekt Punkt für Punkt und belegt jeden Mangel mit Datei und Zeile, ein zweiter versucht jeden Mangel zu widerlegen. Am Ende steht eine Mängelliste nach Schwere (`MAENGELLISTE.md`, `bericht.html`, `ergebnis.json`).

**Mitgelieferte Bereiche** (je 22–25 Punkte, recherchiert u. a. mit OSI, SPDX, REUSE, OpenSSF, OWASP, WCAG, DSGVO): Lizenzen & Urheberrecht · Fehler & Bugs · Korrekte Behauptungen · Sicherheit · Datenschutz · Barrierefreiheit · Rechte · Verständliche Bedienung · Installierbarkeit & Dokumentation. Eigene Bereiche („Jugendschutz“, „Energieverbrauch“ …) recherchiert ein Subagent beim ersten Mal; die Checkliste wird danach wiederverwendet.

| Modus | geprüft | Gegenprüfung |
|---|---|---|
| Schnell | nur Punkte der Schwere kritisch und hoch (hat eine Checkliste keine, alle) | nur kritische Befunde |
| Gründlich | alle Punkte | alle Mängel und unklaren Punkte |

**Kosten und Dauer:** Die Subagenten laufen über dein Claude-Code-Konto und verbrauchen Nutzungskontingent bzw. API-Guthaben. In unseren Testläufen mit allen 9 Bereichen dauerte „schnell“ einige Minuten (bei API-Abrechnung rund 3 $), „gründlich“ 10–20 Minuten (rund 10 $). Das sind grobe Erfahrungswerte; sie hängen von Projektgröße, Modell und Tarif ab.

## Voraussetzungen

- Claude Code
- Node.js ≥ 22 als `node` im Suchpfad (keine npm-Pakete nötig). Bei älterem Node brechen Plugin und CLI mit einer Meldung ab, die die gefundene und die nötige Version nennt.
- Entwickelt und getestet unter macOS. Linux und Windows sind vorgesehen (Pfade, Browser-Start), aber noch nicht im Alltag erprobt.

## Erster Check in 5 Minuten

1. Voraussetzungen prüfen: Claude Code ist installiert, und `node --version` zeigt `v22` oder höher.
2. Plugin installieren, im Terminal:
   ```sh
   claude plugin marketplace add expositions/publish-check
   claude plugin install publish-check@publish-check
   ```
   Alternativ in Claude Code: `/plugin marketplace add expositions/publish-check`, danach `/plugin install publish-check@publish-check`.
3. Claude Code im eigenen Projektordner (neu) starten: `cd ~/Code/mein-projekt && claude`.
4. In Claude Code eingeben: `/publish-check:pruefen oberfläche`. Die Oberfläche öffnet sich im Browser.
5. In der Oberfläche den Projektordner wählen, Modus „Schnell“ einstellen und „Check starten“ klicken.
6. Ergebnis: Jeder Bereich bekommt eine Ampel (grün, gelb, rot), die Mängel erscheinen rechts. Die vollständige Mängelliste liegt danach unter `veroeffentlichungscheck/MAENGELLISTE.md` im Projektordner.

Ein Schnell-Check mit allen 9 Bereichen dauert nach unseren Erfahrungen einige Minuten und verbraucht Nutzungskontingent (bei API-Abrechnung grob 3 $, siehe oben).

## Installation

Im Terminal:

```sh
claude plugin marketplace add expositions/publish-check
claude plugin install publish-check@publish-check
```

Oder in Claude Code: `/plugin marketplace add expositions/publish-check`, danach `/plugin install publish-check@publish-check`. Claude Code danach neu starten.

## Benutzung

```
/publish-check:pruefen oberfläche
```

öffnet die Live-Oberfläche im Browser. Dort Ordner, Bereiche und Modus wählen und „Check starten“. Claude Code arbeitet die Prüfungen ab, solange der Befehl läuft. Jeder Bereich zeigt seine drei Stufen (Checkliste, Prüfung, Gegenprüfung) live; ein Klick auf eine Stufe öffnet ihren Verlauf. Dort lassen sich Stufen neu starten und laufenden Subagenten Hinweise schicken. Mängel erscheinen rechts, sobald ein Bereich geprüft ist. Der Lauf lässt sich jederzeit stoppen.

Direkt aus Claude Code:

```
/publish-check:pruefen ~/Code/mein-projekt schnell
/publish-check:pruefen . Lizenzen, Datenschutz gründlich
/publish-check:pruefen . Barrierefreiheit neu recherchieren
```

Ergebnis: Claude Code nennt am Ende die Zahl der Mängel nach Schwere, die drei wichtigsten und den Pfad zur Mängelliste.

## Wo was liegt

| Ort | Inhalt |
|---|---|
| `<Zielordner>/veroeffentlichungscheck/` | Checklisten, Befunde, Gegenprüfung, Inventar, `MAENGELLISTE.md`, `bericht.html`, `ergebnis.json`. Enthält eine eigene `.gitignore` (`*`), landet also nicht im Repo. Ein neuer Lauf auf denselben Ordner ersetzt Befunde und Mängelliste des vorigen Laufs – zum Aufheben vorher kopieren. |
| `~/.publish-check/laeufe.json` | Stand der letzten 50 Prüfläufe für die Oberfläche (nur für dich lesbar) |
| `~/.publish-check/checklisten/` | selbst recherchierte Checklisten; sie haben Vorrang vor den mitgelieferten |
| `~/.publish-check/ports/` | Port und Zugangsschlüssel des laufenden Servers (nur für dich lesbar, wird beim Beenden gelöscht) |

Umgebungsvariablen: `PUBLISH_CHECK_HOME` (statt `~/.publish-check`), `PUBLISH_CHECK_PORT` (bevorzugter Port, Standard 4360; belegt → die nächsten), `PUBLISH_CHECK_NO_BROWSER=1` (Browser nicht automatisch öffnen).

Die Live-Oberfläche lauscht nur auf `127.0.0.1`. Ihre Adresse enthält einen zufälligen Zugangsschlüssel (`?t=…`), der sich bei jedem Start ändert; ohne ihn sind Befehle, Live-Daten und Berichte gesperrt. Was an Anthropic geht und was lokal bleibt, steht in [DATENSCHUTZ.md](DATENSCHUTZ.md).

**Hooks:** Das Plugin meldet jeden Tool-Aufruf (auch in Sitzungen ohne Prüfung) an den lokalen Server, damit die Oberfläche live mitläuft und „Stoppen“ wirkt. Läuft kein Server, beendet sich der Hook sofort, ohne etwas zu senden.

## Grenzen

- Die Befunde stammen von KI-Subagenten. Die Gegenprüfung sortiert Fehlalarme aus, ersetzt aber keine Rechtsberatung, kein Sicherheitsaudit und keinen Barrierefreiheitstest mit echten Nutzenden.
- Visuelle Prüfungen (Kontraste, Tastaturbedienung) erfolgen anhand des Codes, nicht im laufenden Browser.
- Die Subagenten lesen das geprüfte Projekt und dürfen prüfende Befehle ausführen (z. B. vorhandene Tests). Text im Projekt kann versuchen, sie zu manipulieren (Prompt-Injection). Prüfe fremde Projekte nur mit den üblichen Berechtigungsabfragen von Claude Code, nicht im Modus „alles erlauben“.
- Im Schnellmodus sind nur kritische Befunde gegengeprüft; die Mängelliste sagt das.
- Fehler in Datenflüssen und zerstörerischen Operationen erkennt der Check nicht zuverlässig. In einem Testprojekt wurden übersehen, dass Daten über einen gesetzten HTTP-Proxy liefen und dass beim Schließen einer IMAP-Verbindung Nachrichten endgültig gelöscht wurden. Die Prüfaufträge verlangen diese Prüfung inzwischen ausdrücklich; ein Code-Review ersetzt das nicht.

## Deinstallation

Plugin in Claude Code über `/plugin` entfernen. Danach `~/.publish-check/` und die Ordner `veroeffentlichungscheck/` in geprüften Projekten löschen, falls nicht mehr gebraucht.

## Entwicklung

```sh
npm test                                  # node:test, keine Abhängigkeiten; läuft lokal (es gibt bewusst keine CI)
node plugin/scripts/pc.mjs                # CLI: init, prompt, pruefe-liste, pruefe-befund, merken, bericht, bibliothek
claude plugin validate ./plugin && claude plugin validate .
```

```
plugin/skills/pruefen/SKILL.md   Disponent in der Claude-Code-Hauptsitzung
plugin/agents/                   checklisten-recherche, pruefer, gegenpruefer
plugin/server/                   MCP-Server, Ablaufsteuerung (studio.mjs), lokaler Webserver (hub.mjs), Oberfläche
plugin/scripts/pc.mjs            Inventar, Aufträge, Schema-Prüfung, Bericht (Bibliothek und CLI)
plugin/checklisten/              mitgelieferte Checklisten
plugin/hooks/                    leitet Hook-Ereignisse an den lokalen Server weiter
test/                            Tests
```

Fehler und Vorschläge bitte als [Issue](https://github.com/expositions/publish-check/issues). Sicherheitslücken nicht öffentlich melden, sondern wie in [SECURITY.md](SECURITY.md) beschrieben. Änderungen: [CHANGELOG.md](CHANGELOG.md).

## Lizenz

MIT – siehe [LICENSE](LICENSE). Die mitgelieferten Checklisten verweisen auf ihre Quellen; zitierte Standards und Gesetze gehören ihren jeweiligen Urhebern.
