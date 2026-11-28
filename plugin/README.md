# publish-check (Claude-Code-Plugin)

Veröffentlichungscheck für Software: Subagenten prüfen ein Projekt gegen feste, recherchierte Checklisten (Lizenzen, Fehler, Behauptungen, Sicherheit, Datenschutz, Barrierefreiheit, Rechte, Bedienung, Installation oder eigene Bereiche), gegenprüfen jeden Mangel und erstellen eine Mängelliste. Mit Live-Oberfläche im Browser (deutsch).

Voraussetzungen: Claude Code, Node.js ≥ 22 (prüfen mit `node --version`; bei älterem Node bricht das Plugin mit einer klaren Meldung ab).

```sh
claude plugin marketplace add expositions/publish-check
claude plugin install publish-check@publish-check
```

Benutzung in Claude Code:

```
/publish-check:pruefen oberfläche                  # Live-Oberfläche öffnen
/publish-check:pruefen ~/Code/mein-projekt schnell # direkt prüfen
```

Die Prüfung verbraucht Nutzungskontingent bzw. API-Guthaben deines Claude-Code-Kontos. Ergebnisse liegen im geprüften Ordner unter `veroeffentlichungscheck/` (Mängelliste: `MAENGELLISTE.md`). Fehler in Datenflüssen und zerstörerischen Operationen erkennt der Check nicht zuverlässig; er ersetzt kein Code-Review.

Ausführliche Doku, Grenzen, Datenschutz und Sicherheitshinweise: <https://github.com/expositions/publish-check>

Lizenz: MIT.
