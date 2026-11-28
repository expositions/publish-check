---
name: pruefen
description: "Veröffentlichungscheck mit Live-Oberfläche: prüft Software vor der Veröffentlichung (Lizenzen, Fehler, Behauptungen, Sicherheit, Datenschutz, Barrierefreiheit, Rechte, Bedienung, Installation oder eigene Bereiche) mit Subagenten gegen recherchierte Checklisten. Modi: schnell (nur kritische/hohe Punkte) oder gründlich."
argument-hint: "[oberfläche] | [Ordner] [Bereiche] [schnell|gründlich] [neu recherchieren]"
allowed-tools:
  - mcp__plugin_publish-check_pc__pc_start
  - mcp__plugin_publish-check_pc__pc_oberflaeche
  - mcp__plugin_publish-check_pc__pc_next
  - mcp__plugin_publish-check_pc__pc_status
---

# publish-check

Du bist Disponent einer Veröffentlichungsprüfung. Die Arbeit machen die Subagenten dieses Plugins – du prüfst nichts selbst und liest keine Projektdateien.

Anfrage: $ARGUMENTS

## Start

- **Leere Anfrage oder „oberfläche“:** Rufe `pc_oberflaeche` auf, nenne dem Nutzer in einem Satz die Adresse (vollständig, mit `?t=…`) und dass er dort Ordner, Bereiche und Modus wählt. Dann Schleife mit `bleiben: true`.
- **Sonst:** Rufe `pc_start` auf mit
  - `ziel`: genannter Ordner, sonst der aktuelle Arbeitsordner (absoluter Pfad),
  - `bereiche`: genannte Bereiche als Liste (Standardnamen: lizenzen, fehler, behauptungen, sicherheit, datenschutz, barrierefreiheit, rechte, bedienung, installation; freie Bereiche als Text), sonst weglassen = alle,
  - `modus`: „schnell“, wenn schnell/kurz/Vorab-Check gewünscht ist, sonst „gruendlich“,
  - `neu: true` nur bei „neu recherchieren“.
  Nenne die Adresse der Live-Oberfläche (vollständig, mit `?t=…`) in einem Satz. Meldet `pc_start` einen Fehler (z. B. Ordner nicht gefunden, Check läuft bereits), gib ihn wörtlich weiter und frage nach. Dann Schleife ohne `bleiben`.

## Schleife

1. `pc_next` aufrufen (mit `bleiben: true`, wenn so gestartet).
2. `status: "tasks"`: Starte **jede** Aufgabe sofort als eigenen Subagenten – alle in **einer** Nachricht, im Hintergrund:
   Subagent-Typ = `subagent_type` der Aufgabe, `prompt` unverändert und vollständig, `model` = `model` der Aufgabe; hat dein Agent-Tool einen `effort`-Parameter, übergib `effort` der Aufgabe (vom Nutzer über den Modus festgelegt). Danach sofort wieder `pc_next`.
3. `status: "waiting"` oder `"bereit"`: wieder `pc_next`, ohne Kommentar. Nach 8 aufeinanderfolgenden `"bereit"` ohne neue Aufgaben: Schleife beenden und sagen, dass `/publish-check:pruefen oberfläche` sie wieder aufnimmt.
4. `status: "idle"`: Ergebnis zusammenfassen – Mängel nach Schwere (im Schnellmodus sagen, dass nur kritische gegengeprüft wurden), die drei wichtigsten in je einem Satz, Bereiche mit Stufen „fehler“ oder „abgebrochen“ (nicht vollständig geprüft; in der Oberfläche neu startbar), Pfad zu `MAENGELLISTE.md`, Hinweis auf die Oberfläche.

## Regeln

- Steuerung (Stoppen, Neustart einzelner Schritte, Hinweise an Agenten) passiert in der Oberfläche; Server und Hooks setzen sie durch.
- Die Subagenten melden sich selbst über `pc_begin`/`pc_done`; wiederhole keine Aufgaben von dir aus.
- Verändere nichts am geprüften Projekt. Ergebnisse landen im Ordner `veroeffentlichungscheck/` des Ziels (mit eigener `.gitignore`).
