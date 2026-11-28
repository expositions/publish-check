# Changelog

Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionen nach [SemVer](https://semver.org/lang/de/).

## [0.3.1] – 2026-11-28

Korrekturen aus dem Selbst-Check.

### Behoben
- Fehler werden nicht mehr still verschluckt, sondern gemeldet bzw. als Warnung im Lauf ausgewiesen.
- Plugin und CLI prüfen die Node-Version und brechen bei Node < 22 mit einer klaren Meldung ab.
- Strengere Prüfung von Eingaben.

### Geändert
- Die Prüfaufträge verlangen ausdrücklich, Datenflüsse und zerstörerische Operationen zu prüfen.

### Dokumentation
- README: Schnellstart „Erster Check in 5 Minuten“; Grenzen um Datenflüsse und zerstörerische Operationen ergänzt.

## [0.3.0] – 2026-11-28

### Sicherheit
- Lokaler Server verlangt einen zufälligen Zugangsschlüssel für API, Live-Daten, Berichte und Hook-Endpunkt; Port-Datei mit Rechten 0600; der Hook sendet nichts an veraltete Port-Dateien.
- Content-Security-Policy, `X-Frame-Options`, `Referrer-Policy: no-referrer`; Bericht mit eigener CSP; Nullbytes und unbekannte HTTP-Methoden werden abgelehnt; kein Absturz bei fehlerhaften Anfragen.
- Zugangsdaten in Git-Remotes werden im Inventar entfernt.

### Behoben
- Ein Lauf blieb für immer „läuft“, wenn eine Stufe fehlschlug, ein Subagent nie startete oder sich nicht mehr meldete (Wachhund, Folgestufen werden abgebrochen).
- Ungültige oder halbe Ergebnisdateien gescheiterter Stufen erschienen im Bericht als „geprüft, keine Mängel“.
- Subagent beendet ohne `pc_done`: gültige Datei wird übernommen, ungültige einmal automatisch nachgebessert.
- Neustart einer Stufe verwarf alte Ergebnisdateien nicht und konnte hinter einer gescheiterten Stufe hängen bleiben.
- Entfernen eines gestoppten Laufs mit noch aktivem Subagenten konnte den Server abstürzen lassen.
- Nach einem Server-Neustart liefen offene Stufen abgebrochener Läufe unerwartet weiter; Zustandsdatei wird atomar geschrieben, beim Beenden gesichert, defekte Dateien werden beiseitegelegt.
- Schnellmodus mit frisch recherchierter Checkliste ohne kritische/hohe Punkte erzeugte einen leeren Prüfauftrag.
- Validierung: doppelte und unbekannte Punkt-IDs, Zusatzbefunde, Belege und Gegenprüfungs-Urteile werden geprüft; kaputte Eingaben führen nicht mehr zu Abstürzen.
- Verzeichnis-Scan ohne git: Limit griff nicht, eigener Ergebnisordner wurde mitgezählt, unlesbare Ordner brachen den Lauf ab.
- Mehrfach genannte Bereiche (Slug oder Titel) werden zusammengefasst; Bereichstitel wie „Lizenzen & Urheberrecht“ werden erkannt.
- CLI lief nicht, wenn sie über einen Symlink-Pfad aufgerufen wurde.
- Mängelliste: Tabellen und Absätze bleiben bei `|` oder Zeilenumbrüchen in Agenten-Texten intakt.
- Installationsbefehl im README war falsch.

### Barrierefreiheit (Oberfläche)
- Tastaturfokus und geöffnete Details bleiben bei Live-Aktualisierungen erhalten.
- Verlauf als modaler Dialog mit Fokusführung; Escape schließt, Fokus kehrt zurück.
- Kontraste ≥ 4,5:1 (keine halbtransparenten Texte mehr), Fokusrahmen auch in der dunklen Seitenleiste sichtbar, Mindestgröße der Schaltflächen.
- Ampeln zusätzlich als Text; Statusmeldungen über `aria-live`; beschriftete Eingabefelder; Überschriften- und Landmark-Struktur; Fortschritt als `<progress>`; Darstellung bei 320 px Breite ohne horizontales Scrollen.
- Rückfragen vor Stoppen und Neustart; Kostenhinweis vor dem Start.

### Hinzugefügt
- Testsuite (`npm test`, node:test, ohne Abhängigkeiten).
- `PUBLISH_CHECK_HOME` verlegt alle Dateien (Zustand, Bibliothek, Port-Dateien). (bisher nur die Bibliothek, undokumentiert).
- SECURITY.md, DATENSCHUTZ.md, CHANGELOG.md.

## [0.2.0]

- Live-Oberfläche, Schnell- und Gründlich-Modus, 9 mitgelieferte Checklisten.
