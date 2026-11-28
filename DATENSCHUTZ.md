# Datenschutz

publish-check selbst hat keine Telemetrie, keine Analyse und keinen eigenen Server im Internet. Es nutzt Claude Code; was Claude Code an Anthropic überträgt, regeln die Bedingungen und Datenschutzhinweise deines Claude-Kontos.

## Was an Anthropic geht (über Claude Code)

- **Inhalte des geprüften Projekts**, soweit die Subagenten sie lesen oder Befehlsausgaben sehen (Quelltext, Doku, Konfiguration, Testausgaben). Liegen im Projekt personenbezogene Daten oder Geheimnisse, können auch diese gelesen werden.
- **Aufträge und Ergebnisse der Subagenten** (Checklisten, Befunde, Gegenprüfung) sowie Hinweise, die du in der Oberfläche an Agenten schickst.
- **Recherche:** Für neue Checklisten nutzt ein Subagent die Websuche und ruft öffentliche Seiten ab.
- Die Adresse der Oberfläche samt lokalem Zugangsschlüssel erscheint in der Claude-Code-Sitzung. Der Schlüssel taugt nur für den Zugriff auf `127.0.0.1` deines Rechners.

## Was nur lokal liegt

| Ort | Inhalt | Löschen |
|---|---|---|
| `<Zielordner>/veroeffentlichungscheck/` | Inventar (Dateiliste, Git-Remote ohne Zugangsdaten, Lizenzen der npm-Pakete), Checklisten, Befunde mit Auszügen aus dem Code, Berichte | Ordner löschen |
| `~/.publish-check/laeufe.json` | die letzten 50 Prüfläufe mit Pfaden und Mängeln (Dateirechte 0600) | Lauf in der Oberfläche entfernen oder Datei löschen |
| `~/.publish-check/checklisten/` | selbst recherchierte Checklisten | Dateien löschen |
| `~/.publish-check/ports/` | Port, Prozess-ID, Zugangsschlüssel (0600; wird beim Beenden gelöscht) | – |
| Arbeitsspeicher des lokalen Servers | Verlauf der Tool-Aufrufe je Stufe (gekürzt), für die Live-Ansicht; wird nicht gespeichert | Claude Code beenden |

Die Hooks senden Tool-Aufrufe (Werkzeugname, gekürzte Ein- und Ausgaben) nur an den lokalen Server auf `127.0.0.1` und nur, solange er läuft. Mit `PUBLISH_CHECK_HOME` lässt sich der Speicherort `~/.publish-check` ändern.

## Empfehlung

Prüfe keine Projekte mit echten Kundendaten oder gültigen Zugangsdaten, wenn diese nicht an Anthropic übertragen werden dürfen. Für Organisationen gilt der jeweilige Vertrag mit Anthropic (z. B. zu Auftragsverarbeitung und Datenaufbewahrung).
