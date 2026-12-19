# Exile Kompass

Lootfilter-Generator und Handels-Rechner für Path of Exile 2 – als Webseite auf GitHub Pages.

- **Lootfilter:** Build einfügen, Klasse wählen, Filter direkt in den PoE2-Ordner speichern.
- **Handel:** Währungsrechner, Preisvergleich, „Verkaufen oder Händler?“ – mit Live-Kursen.

## Wie die Live-Updates funktionieren
- `.github/workflows/deploy.yml` läuft **stündlich** und bei jeder Änderung:
  holt mit `scripts/update-prices.mjs` die Börsenpreise von [poe.ninja](https://poe.ninja/poe2) und veröffentlicht die Seite neu.
- Die Seite prüft `version.json` und bietet neue Versionen automatisch zum Neuladen an.

## Einrichtung (einmalig)
1. Settings → Pages → **Source: GitHub Actions**.
2. Actions → „Seite & Preise aktualisieren“ → **Run workflow**.

Preisdaten: poe.ninja (nicht mit Grinding Gear Games verbunden). Basisfilter: NeverSink's filter 2 (MIT-Lizenz).
