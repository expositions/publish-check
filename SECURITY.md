# Sicherheit

## Lücken melden

Bitte Sicherheitslücken **nicht** als öffentliches Issue melden, sondern vertraulich über GitHub Security Advisories:
<https://github.com/expositions/publish-check/security/advisories/new>

Hilfreich sind: betroffene Version, Schritte zum Nachvollziehen, mögliche Auswirkung. Das Projekt wird ehrenamtlich gepflegt; wir bemühen uns, den Eingang innerhalb einer Woche zu bestätigen, und melden uns, sobald eine Einschätzung oder ein Fix vorliegt. Veröffentlicht wird nach dem Fix, gern mit Nennung der meldenden Person.

## Unterstützte Versionen

Sicherheitskorrekturen gibt es nur für die jeweils neueste Version.

## Angriffsfläche in Kürze

- **Lokaler Webserver** (`plugin/server/hub.mjs`): lauscht nur auf `127.0.0.1`, lehnt fremde `Host`- und `Origin`-Header ab (DNS-Rebinding, CSRF), nimmt nur `application/json` an und verlangt für API, Live-Daten, Berichte und Hook-Endpunkt einen zufälligen Schlüssel, der bei jedem Start neu erzeugt wird. Content-Security-Policy, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- **Port-Datei** (`~/.publish-check/ports/*.json`): enthält Port, PID und Schlüssel, Dateirechte `0600`. Der Hook sendet nur, wenn der dort genannte Serverprozess noch läuft.
- **Von Subagenten erzeugte Dateien** werden in der Oberfläche als Text bzw. mit `sandbox`-CSP ausgeliefert, nie als ausführbares HTML; der Bericht `bericht.html` maskiert alle Inhalte und verbietet Skripte.
- **Subagenten** lesen das geprüfte Projekt und dürfen prüfende Befehle ausführen. Inhalte des Projekts können sie per Prompt-Injection zu unerwünschten Aktionen bewegen. Die Berechtigungsabfragen von Claude Code bleiben die maßgebliche Schutzschicht; prüfe fremde Projekte nicht mit pauschal erlaubten Befehlen.
- Andere Programme desselben Benutzerkontos können die Port-Datei lesen; das Plugin schützt nicht gegen Schadsoftware unter dem eigenen Konto.
