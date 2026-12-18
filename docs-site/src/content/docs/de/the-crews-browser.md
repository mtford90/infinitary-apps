---
source:
  start:
    "97a4321c6dc93ec5"
  "#a-tasks-own-browser":
    "e33b144df71ab1e4"
  "#how-it-finds-pages":
    "07592330cd06580f"
  "#watch-it-work":
    "455a6343663f2418"
  "#take-control":
    "80e0d46038b47f19"
  "#point-at-a-place-on-the-page":
    "e68207c02e049af8"
  "#when-a-page-needs-you":
    "00899ce5117f2c30"
  "#signed-in-sites":
    "9238972fb5a402e0"
  "#private-sites":
    "06be0830f254c7a1"
  "#purchases-and-bookings-are-yours":
    "9ddf67213f52de9a"
  "#files-and-downloads":
    "e5a532ba7dfc59d5"
  "#on-your-other-computers":
    "3c5b77fe6edff70f"
  "#a-browser-of-your-own":
    "621fb83374b283c9"
  "#import-your-bookmarks-and-history":
    "99c8ce847d586f09"
title: Der Browser der Crew
description: Ein Crewmitglied kann für seine Aufgabe Websites in einem eigenen Browser öffnen. Sieh ihm zu, übernimm die Steuerung, wenn eine Seite dich braucht, und entscheide, welche deiner Anmeldungen spätere Aufgaben nutzen dürfen.
---

Ein Crewmitglied kann für seine Aufgabe einen eigenen Browser haben.
Er öffnet Websites und Seiten, die dein Projekt bereitstellt, liest sie, klickt und tippt darin und macht Bilder davon für das Protokoll der Aufgabe.
Du kannst ihm bei der Arbeit zusehen, die Steuerung übernehmen, wenn eine Seite einen Menschen braucht, und sie wieder zurückgeben.
Ein Kauf, eine Buchung oder alles andere, das dich bindet, bleibt immer deine Sache.

Wenn Ihre Organisation Aufgabenbrowser auf dem Hauptcomputer oder auf dem Computer deaktiviert, auf dem die Aufgabe läuft, hat die Aufgabe keinen Browser-Tab. Ein geöffneter Aufgabenbrowser wird geschlossen. Links und Anmeldungen, die Sie öffnen, nutzen weiterhin Ihren Standardbrowser. Gespeicherte Website-Anmeldungen und private Websites können Sie weiterhin in den Einstellungen entfernen.

Ist der Arbeitscomputer nicht verbunden, wenn der Heimcomputer die Aufgabenbrowser ausschaltet, gilt dort bis zur nächsten Verbindung die zuletzt empfangene Richtlinie.

<img class="picture-dark" src="/pictures/browser-dark.webp" alt="Die Karte einer Aufgabe auf ihrem Tab „Browser“, während du die Steuerung hast: „Steuerung zurückgeben“ steht am Anfang der Adressleiste über einer ausgedachten Vereinsseite, die Zeile darunter sagt, dass das Crewmitglied die Seite nicht sieht. Daneben bittet die Entscheidungskarte des Crewmitglieds dich, dich auf der Seite des Vereins anzumelden." width="1272" height="636" />
<img class="picture-light" src="/pictures/browser-light.webp" alt="Die Karte einer Aufgabe auf ihrem Tab „Browser“, während du die Steuerung hast: „Steuerung zurückgeben“ steht am Anfang der Adressleiste über einer ausgedachten Vereinsseite, die Zeile darunter sagt, dass das Crewmitglied die Seite nicht sieht. Daneben bittet die Entscheidungskarte des Crewmitglieds dich, dich auf der Seite des Vereins anzumelden." width="1272" height="636" />

## Der eigene Browser einer Aufgabe {#a-tasks-own-browser}

Der Browser läuft auf dem Computer, auf dem die Aufgabe läuft, und gehört genau zu dieser einen Aufgabe.
Er startet leer und bei nichts angemeldet und ist von deinem eigenen Browser getrennt, sodass er nie die Anmeldungen, den Verlauf oder die gespeicherten Passwörter deines eigenen Browsers nutzt.
Die Aufgabe nutzt den integrierten Browser von Infinitary. Er erscheint nicht auf deinem Bildschirm, auch wenn das Crewmitglied die Seite aufnimmt.
Auf einem Computer, den deine Organisation verwaltet, kann ihr Administrator Chrome oder Edge vorschreiben: Dann startet jeder Browser mit einem frischen Profil unter der Browserrichtlinie der Organisation, und ist keiner nutzbar, öffnet sich der Browser nicht, und das Crewmitglied und der Browser-Tab sagen, warum.
Nichts, was eine Seite verlangt, öffnet sich in deinem eigenen Browser oder in einer anderen App.
Auch eine Anmeldung, die eine App auf deinem Computer öffnen will, etwa einen Authenticator, wird abgelehnt.
Wenn du die Steuerung hast, sagt es dir die Zeile unter der Adressleiste: Melde dich anders an, etwa mit einem Code.

Der Browser eines Crewmitglieds darf Folgendes öffnen:

- öffentliche Websites über https;
- Seiten auf demselben Computer, etwa ein Projekt, das das Crewmitglied dort laufen lässt;
- eine Website in deinem Büro-, Heim- oder VPN-Netzwerk, sobald du sie unter [Private Websites](#private-sites) einträgst.

Solange das Crewmitglied steuert, sagt der Browser Nein, wenn eine Seite deine Kamera, dein Mikrofon, die Zwischenablage oder Mitteilungen verlangt.
Eine Website, die einen Passkey verlangt, erfährt, dass es keinen gibt, und bietet deshalb einen anderen Weg an, etwa ein Passwort oder einen Code.
Braucht eine Seite eine Anmeldung, einen Code oder eine Zahlung, fragt das Crewmitglied dich ([weiter unten](#when-a-page-needs-you)).

Der Browser stoppt, wenn das Crewmitglied ihn schließt, wenn du **Browser stoppen** drückst, wenn seine Aufgabe geschlossen wird, nach 30 Minuten ohne Nutzung, solange niemand zusieht, oder wenn Infinitary beendet wird.
Jeder Computer führt so viele Aufgabenbrowser gleichzeitig aus, wie sein Arbeitsspeicher zulässt: einen pro 4 GB, höchstens einen pro Prozessor und nie mehr als 16.
Ein Computer mit 16 GB führt vier aus, einer mit 8 GB zwei.

## Wie es Seiten findet {#how-it-finds-pages}

Ein Crewmitglied findet Seiten im Web mit einem Suchwerkzeug, nicht mit seinem Browser, sodass seine Suchen nie ein Browserfenster öffnen und keine Prüfung einer Suchmaschine, ob ein Mensch da ist, es aufhält.
Es sucht mit den Quellen, die du unter **Websuche** in Einstellungen → **Intelligenz** erlaubst: mit der Suche seines eigenen Tarifs, wenn diese Quelle erlaubt ist, sonst mit der ersten erlaubten Quelle der Liste ([Websuche](/de/subscriptions-and-quota/#web-search)).
Crewmitglieder auf Antigravity suchen mit ihrem eigenen Suchwerkzeug.
Sie öffnen den Browser nur, um eine Seite zu benutzen, etwa um sich anzumelden, zu klicken oder ein Formular auszufüllen.
Ist jede Quelle ausgeschaltet, hat ein Crewmitglied kein Suchwerkzeug: Es sucht weiter im Browser und versucht eine andere Suchmaschine, wenn eine fragt, ob es ein Mensch ist.
Antwortet keine Suchmaschine, öffnet es Adressen, die es schon kennt, und sagt in seinem Bericht, was es nicht finden konnte.
Ein Crewmitglied liest eine gefundene Seite, wo es geht, ohne seinen Browser.
Fragt eine Seite, die die Aufgabe braucht, ob es ein Mensch ist, fragt das Crewmitglied dich ([weiter unten](#when-a-page-needs-you)).

## Bei der Arbeit zusehen {#watch-it-work}

Auf Desktop-Bildschirmen mit hoher Pixeldichte werden Text und feine Details im integrierten Browser schärfer, sobald sich die Seite nicht mehr ändert. Das Seitenlayout und die Klickpositionen bleiben gleich.
Wenn das Bild mit mehr Details zu groß wäre, nutzt der Browser die normale Übertragung.

Öffne die Karte der Aufgabe und wähl ihren Tab **Browser**, der **Browser** und den Titel der Seite zeigt.
Auch **Browser anzeigen** in der Befehlssuche öffnet ihn, wenn du auf einer Karte zur Aufgabe bist, mit der Karte eines Crewmitglieds neben der Seite.
Die Karte eines Crewmitglieds kann außerdem eine Schaltfläche tragen, etwa „Try it“ oder „View booking“, die den Browser neben dieser Karte öffnet.
Hat das Crewmitglied die Seite für dich zum Ausprobieren gebaut, kann seine Schaltfläche sie unter deiner Kontrolle öffnen.

Die Zeile über der Seite zeigt **Zurück**, **Vorwärts** und **Neu laden**, das Adressfeld, **Zeigen auf** und **Mehr**.
Das Adressfeld beginnt mit **Steuerung übernehmen**, dessen Punkt zeigt, wer gerade steuert, und zeigt dann die Adresse der Seite und was das Crewmitglied zuletzt getan hat.
Solange du zusiehst, ist die Seite ein Bild dessen, was das Crewmitglied sieht, und deine Klicks erreichen sie nicht.
Unter **Mehr** findest du **Einpassen** oder **Originalgröße**, **Browser stoppen**, **Seitenadresse kopieren** und **Problem melden**, was eine Nachricht an deinen ersten Offizier beginnt, die du zu Ende schreibst.

Neben der Seite zeigt eine Spalte die Unterhaltung des Crewmitglieds und ein Feld, um ihm zu schreiben, wo immer das Fenster der Seite genug Platz lässt.
In einem schmalen Fenster klappt sie zu einer Zeile „Crewmitglied“ unter der Seite mit seinen jüngsten Worten ein, und ⌘\ (Ctrl+\ unter Linux und Windows) klappt sie auf oder ein.
**An** oben in der Spalte wählt, an wen deine Worte gehen: **Diese Karte**, die Karte neben der Seite, solange eine da ist; **Crewmitglied**, die Unterhaltung des Crewmitglieds; oder **Erster Offizier**, dein erster Offizier, zu dieser Aufgabe.
Dein erster Offizier liest deine Worte und die Stellen, auf die du zeigst, nie die Seite.
Tab und die Pfeiltasten erreichen **An**, und ⇧⌘L (Ctrl+Shift+L unter Linux und Windows) bringt dich in das Feld, das es zeigt.
Wenn die Karte eines Crewmitglieds neben der Seite steht, hält **Gemeinsam durchgehen** darunter diese Karte dort, während ihr Runde für Runde vorgeht: Du schreibst, und das Crewmitglied ändert die Seite und überarbeitet dieselbe Karte.
Neue Karten der Aufgabe warten im Stapel, bis du sie öffnest, und **Zurück zur Karte** bringt ihre Auswahl nach vorn, wenn du fertig bist.
Mit „Ausblenden“ oder Esc legst du die Ansicht weg, und der Browser läuft weiter.

Ein gestoppter Browser nennt den Grund.
**Erneut öffnen** startet einen frischen Browser auf der Seite, auf der er war, nur bei den Websites angemeldet, die diese Aufgabe noch nutzen darf; die Schaltfläche gibt es nicht mehr, sobald die Aufgabe geschlossen ist.

## Die Steuerung übernehmen {#take-control}

1. Drück in der Zeile über der Seite **Steuerung übernehmen**.
   Das Crewmitglied beendet zuerst seine aktuelle Aktion, und die Zeile zeigt „das Crewmitglied beendet seine aktuelle Aktion …“.
2. Die Zeile färbt sich violett, ihre Schaltfläche heißt **Steuerung zurückgeben**, und die Zeile darunter sagt, dass das Crewmitglied diese Seite nicht sieht.
   Deine Klicks, dein Scrollen, Tippen und Einfügen erreichen jetzt die Seite.
3. Drück **Steuerung zurückgeben**, um sie zurückzugeben.
   Bevor du das tust, erinnert dich die Ansicht: „Wenn du die Steuerung zurückgibst, kann das Crewmitglied diesen Browser lesen und nutzen, auch angemeldete Seiten.“

Nichts anderes verschiebt die Steuerung: kein Klick auf die Seite, keine Anmeldung, keine Weiterleitung, kein Ausblenden, keine geschlossene Karte und kein Zeitablauf.
**Browser übernehmen oder zurückgeben** in der Befehlssuche tut dasselbe für den Browser, der gerade auf dem Bildschirm ist.

Solange du die Steuerung hast:

- wird nichts, was du auf der Seite tust, aufgezeichnet, und das Crewmitglied erfährt nie, was die Seite in deiner Zeit gezeigt hat, außer dem Namen einer Website, die eine andere App öffnen wollte;
- du kannst eine Webadresse ins Adressfeld tippen oder einfügen, in das dich ein Klick oder ⌥⌘L (Strg+Alt+L unter Linux und Windows) bringt, und sie mit Enter öffnen; nichts hält fest, was du dort tippst, also muss ein Anmeldelink aus deinen E-Mails nie durch eine Karte;
- eine Website, die über https nicht antwortet, oder ein Link, der zu einfachem http führt, bietet in der Zeile unter dem Adressfeld **Über http öffnen** an; dein Klick öffnet diese Website über http, bis du die Steuerung zurückgibst, das Feld zeigt dort **Nicht sicher**, und das Crewmitglied öffnet Websites weiterhin nur über https;
- fragt dich eine Seite, die deine Kamera, dein Mikrofon, die Zwischenablage oder Mitteilungen verlangt, in einer Zeile über der Seite, mit **Einmal erlauben** und **Nicht jetzt**, und „Steuerung zurückgeben“ nimmt zurück, was du erlaubt hast;
- öffnet eine Seite, die eine Datei verlangt, die eigene Dateiauswahl von Infinitary für dich.

Nachdem du die Steuerung zurückgegeben hast, sieht sich das Crewmitglied die Seite neu an.
Was du in die Felder der Seite getippt hast, liest es nicht: Sie erscheinen als ausgefüllt, ihre Worte bleiben verborgen.
Ein Bild der Seite macht es nur mit einem Grund, den es angibt und der in der Aktivität der Aufgabe steht, und nie von einer Seite, die enthält, was du getippt hast.

## Auf eine Stelle der Seite zeigen {#point-at-a-place-on-the-page}

Um dem Crewmitglied etwas zu einer Stelle der Seite zu sagen, zeig darauf.

1. Drück in der Zeile über der Seite **Zeigen auf**, oder ⇧⌘A (Ctrl+Shift+A unter Linux und Windows).
   Die Seite wird angehalten, und nichts, was du tust, erreicht sie.
2. Drück auf eine Stelle, zieh einen Rahmen, oder wähl **Freihandlinie** und zeichne eine Linie.
   Mit der Tastatur gehst du mit den Pfeiltasten durch die Dinge auf der Seite und drückst Enter.
3. Schreib einen Kommentar, oder lass ihn leer, und drück **Vormerken**.
   Die Notiz zeigt genau das Bild, das gesendet wird.

Um auf einen Teil der Seite zu zeigen, etwa eine Schaltfläche, eine Überschrift oder eine Zeile, wähl **Teil der Seite**.
Es erscheint, sobald die Seite stillhält und sich jedes Feld darauf finden lässt; auf jeder anderen Seite zeigst du stattdessen mit einem Rahmen oder einer Linie.
Der Teil unter dem Zeiger leuchtet mit seinem Namen auf, und ein Druck darauf wählt ihn.
Mit der Tastatur gehen die Pfeiltasten nach oben und unten hinaus zum umgebenden Teil und hinein zum ersten Teil darin, die Pfeiltasten nach links und rechts zu den Teilen daneben, und Enter wählt den leuchtenden Teil.
**Zeigen auf** bleibt nach jeder Wahl an, sodass du mehrere Teile wählen kannst.
Ist jede Markierung auf einem Bild ein gewählter Teil, ist das gesendete Bild eng um sie zugeschnitten; steht auch ein Rahmen oder eine Linie darauf, wird das ganze Bild gesendet.
Neben dem Bild bekommt das Crewmitglied, was der Teil ist: seinen Platz in der Seite, seine Wörter, seine Rolle und seinen Namen, seine Größe und sein Aussehen und auf einer mit React im Entwicklungsmodus gebauten Seite die Komponente, die ihn gezeichnet hat.
Was du eingegeben hast, bekommt es nie: Ein Feld, in das du geschrieben hast, wird als Feld gewählt, ohne seine Wörter.
Auf seinem Bild ist jedes Feld verdeckt, ebenso ein eingebetteter Rahmen, der ein Feld enthält oder sich nicht lesen lässt; und wo sich nicht alle Felder finden lassen, wird dieses Bild mit keiner Markierung darauf gesendet, und die Notiz sagt das, wie auch dann, wenn sich ein Bild nicht zeichnen lässt.
Die Notiz eines gewählten Teils bietet außerdem **Kopieren**, das kopiert, was die Notiz sagt, und **Sag es deinem ersten Offizier**, das die Notiz in das Nachrichtenfeld deines ersten Offiziers legt, mit einem Bild nur dieses Teils, wo sich eins zeichnen lässt, sodass du sie vor dem Senden siehst.

Esc verlässt **Zeigen auf** ohne Notiz.

Die Notiz wartet über dem Feld, das **An** zeigt, und geht mit dem, was du dort sendest.
Bei **Diese Karte** geht sie mit deiner Antwort an die Karte neben der Seite; bei **Crewmitglied** mit deiner nächsten Nachricht an das Crewmitglied.
Nichts erreicht das Crewmitglied, bevor du sendest.
Dann bekommt das Crewmitglied das Bild mit deinen Markierungen, die Adresse und den Titel der Seite und den Namen dessen, was du markiert hast.
Bei **Erster Offizier** bekommt dein erster Offizier die Adresse und den Titel der Seite und den Namen dessen, was du markiert hast, nie das Bild.
Dort bietet die Notiz eines gewählten Teils **Kopieren** ohne **Sag es deinem ersten Offizier**, denn die Notiz geht ohnehin an deinen ersten Offizier, mit dem, was der Teil ist, und ohne Bild.

**Zeigen auf** funktioniert, während du zusiehst und während du die Steuerung hast.
Während du die Steuerung hast, sagt die Notiz: „Beim Senden sieht das Crewmitglied dieses Bild der Seite.“

## Wenn eine Seite dich braucht {#when-a-page-needs-you}

Ein Crewmitglied, das auf der Seite einen Menschen braucht, für eine Anmeldung, einen Code oder eine Zahlung, fragt dich auf einer Entscheidungskarte.
Die Karte nennt die Website und den Grund, mit einer Schaltfläche für deinen Teil, etwa „Open browser and sign in“, neben einer wie „Leave waiting“.
Währenddessen wartet der Browser auf dich, und die Browser-Zeile der Aufgabe zeigt „pausiert, wartet auf deine Hilfe“.

Drück die Schaltfläche der Karte, und die Seite öffnet sich unter deiner Kontrolle, mit der Karte daneben.
Die Karte hält ihre Anweisungen und alle Werte zum Kopieren im Blick, und mit ihrem Feld kannst du dem Crewmitglied schreiben, während du arbeitest.
Wenn du fertig bist, drück **Steuerung zurückgeben**.
Die Karte verschwindet, das Crewmitglied macht weiter, und alle Worte, die noch im Feld der Karte stehen, gehen mit deiner Rückgabe mit.

## Angemeldete Websites {#signed-in-sites}

Wenn ein Crewmitglied dich bittet, dich anzumelden oder ein Konto anzulegen, bleibt das, wobei du dich anmeldest, im eigenen Browserprofil dieses Computers.
Die Anmeldung gilt für die ganze Website, sodass eine Anmeldung auf der eigenen Anmeldeseite von example.com auch für ihre anderen Seiten gilt, etwa developer.example.com.
Wenn du **Steuerung zurückgeben** drückst, fragt dich eine Zeile über der Seite, was spätere Aufgaben tun dürfen, etwa „Deine Anmeldung bei example.com bleibt auf diesem Computer. Spätere Aufgaben:“:

- **Ohne Nachfrage nutzen** steht vorn und ist für eine neue Website ausgewählt.
  Eine spätere Aufgabe öffnet die Website angemeldet, ohne Karte, und ihre Aktivität nennt es jedes Mal.
  Eine Zahlung oder eine endgültige Übermittlung deckt das nie ab.
- Bei **Jedes Mal fragen** fragt eine spätere Aufgabe, die die Website braucht, auf ihrer Karte, die neben **Selbst anmelden** zusätzlich **Meine Anmeldung bei example.com nutzen** zeigt.
  Ein Klick lässt den Browser dieser Aufgabe die Website angemeldet nutzen, und du tippst nichts.

Eine Regel gilt für Aufgaben aus allen Projekten auf diesem Computer.
Ein Browser, der eine angemeldete Website nutzt, öffnet nur diese Website und die Anmeldeseiten, über die er gekommen ist; jede andere Website öffnet sich abgemeldet.
Eine Aufgabe behält die angemeldeten Websites, die sie nutzen darf, wenn ihr Browser von selbst stoppt oder die App neu startet, bis du **Browser stoppen** drückst oder die Aufgabe geschlossen wird.
Meldest du dich aus einem anderen Grund an, etwa nachdem du selbst **Steuerung übernehmen** gedrückt hast, hält die Anmeldung meist nur, bis dieser Browser stoppt.
Die Zeile unter der Seite sagt, welcher Fall es ist, etwa „vorübergehend · behält, wobei du angemeldet bist, bis er stoppt“.

Jeder Computer behält seine eigenen Anmeldungen, und keine wird auf einen anderen Computer oder in eine Datei kopiert.
Sie bleiben im Browserprofil dieses Computers, nicht im geschützten Speicher, und sind daher so sicher wie die Anmeldung und die Festplatte dieses Computers selbst.

Auf dem Computer, auf dem dein erster Offizier lebt, steht die Liste in den Einstellungen → **Geheimnisse** unter **Angemeldete Websites**, mit den Websites jedes Computers unter seinem Namen.
Auf einem Computer, der deinen ersten Offizier von woanders aus steuert, steht sie in den Einstellungen → **Allgemein** unter **Website-Anmeldungen**.
Jede Website zeigt, wann du dich angemeldet hast, ihre Regel **Spätere Aufgaben** und **Entfernen**, was dich auf diesem Computer sofort abmeldet.
**Alle entfernen** meldet diesen Computer bei jeder Website ab, auch bei Anmeldungen, die nie in die Liste kamen.

Websites beenden ihre Anmeldungen von Zeit zu Zeit selbst, und das Crewmitglied fragt dich dann erneut.
Hat eine gespeicherte Anmeldung die Seite nicht angemeldet, steht auf der nächsten Karte **Selbst anmelden** vorn, und **Meine Anmeldung nutzen (hat letztes Mal nicht funktioniert)** bleibt als zweite Wahl.

## Private Websites {#private-sites}

Eine Website in deinem Büro-, Heim- oder VPN-Netzwerk ist nur erreichbar, wenn du sie einträgst.
Braucht ein Crewmitglied eine, fragt dich dein erster Offizier auf einer Karte, etwa „Let task browsers reach wiki.corp.example?“.
Drück **Erlauben**, um sie hinzuzufügen, oder **Nicht jetzt**; dein erster Offizier trägt nie selbst eine ein.

Die Liste steht unter **Private Websites** in den Einstellungen → **Integrationen** und gilt auf allen deinen Computern.

- Drück **Website**, tipp einen Namen wie `wiki.corp.example` und drück **Hinzufügen**.
- Ein Suffix wie `.corp.example.com` deckt jeden Namen darunter ab.
- Ein Eintrag ist ein Name, nie eine numerische Adresse.
- **Entfernen** nimmt eine Website von der Liste, und Aufgabenbrowser erreichen sie sofort nicht mehr.

Eine eingetragene Website öffnet sich über https oder http, von jeder Seite aus, wie in einem gewöhnlichen Browser.
Sie erreicht nie ein Programm, das nur innerhalb des Computers selbst lauscht.

## Käufe und Buchungen sind deine Sache {#purchases-and-bookings-are-yours}

Ein Kauf, eine Buchung oder jede andere Übermittlung, die dich bindet, ist deine Sache, auf der eigenen Seite der Website, unter deiner Kontrolle.
Das Crewmitglied füllt sie bis zur letzten Schaltfläche aus und hält dort an.

Dann fragt es auf einer Prüfkarte, die nennt, wozu du dich verpflichtest, gelesen von der Seite, wie sie jetzt ist.
Bei einer Reise sind das die Strecke, Daten und Uhrzeiten, Fahrgäste, Verkäufer, Gesamtpreis und Währung sowie die Gepäck- und Tarifbedingungen.
Die Karte nennt auch alles, was noch unsicher ist, und was sich seit deiner letzten Wahl geändert hat.
Ihre Schaltfläche nennt deinen Teil, etwa „Open browser and pay“, neben einer wie „Stop here“.

- Ändern sich Preis oder Bedingungen nach der Prüfung, hält das Crewmitglied an und fragt erneut.
- Nachdem du bezahlt und die Steuerung zurückgegeben hast, liest das Crewmitglied, was die Seite als Ergebnis zeigt, und behält nur das Resultat, etwa eine Buchungsnummer.
  Die Kartendaten, die du getippt hast, bleiben vor ihm verborgen.
- Bestätigt die Seite es nicht, sagt das Crewmitglied klar, dass es nicht weiß, ob es durchgegangen ist.
  Es sendet es nie erneut und sieht dort nach, wo die Website es auflistet, etwa bei deinen Buchungen, bevor es dich fragt.
- Der Browser sendet ein Formular nie zweimal: Das Neuladen einer Seite, die ein Formular beantwortet hat, sendet es nicht noch einmal.

## Dateien und Downloads {#files-and-downloads}

Eine Datei, die eine Seite herunterlädt, auch eine, die du herunterlädst, während du die Steuerung hast, wird bei den Nachweisen der Aufgabe gespeichert, und die Aktivität der Aufgabe vermerkt jede einzelne.
Verlangt eine Seite eine Datei, kann das Crewmitglied ihr nur eine Datei aus der Arbeitskopie der Aufgabe geben.
Eine Datei, die es nicht hat, musst du geben: Es fragt dich auf einer Karte, die dir den Browser übergibt.

## Auf deinen anderen Computern {#on-your-other-computers}

Eine Aufgabe, die auf einem deiner anderen Computer läuft, hat ihren Browser dort.
Du siehst ihm zu und übernimmst die Steuerung aus jedem Fenster, wie bei einem Browser auf dem Computer, den du gerade nutzt.
Dieser Computer behält seine eigenen angemeldeten Websites, und die Liste der [privaten Websites](#private-sites) gilt auch dort.
Eine Seite dort, die eine Datei verlangt, während du die Steuerung hast, wartet auf das Crewmitglied, weil die Dateiauswahl von Infinitary diesen Computer nicht erreicht.
Siehe [Deine anderen Computer](/de/your-other-computers/).

## Ein Browser nur für dich {#a-browser-of-your-own}

Du kannst neben deiner Unterhaltung einen Browser nur für dich öffnen, für eine Seite, die nur du sehen solltest, etwa deine Bank oder einen Link aus deinen E-Mails.

1. Öffne die Befehlssuche mit ⌘K (Ctrl+K unter Linux und Windows) und wähl **Browser öffnen**.
   Der Browser öffnet sich neben deiner Unterhaltung, sein Adressfeld ist bereit für deine Eingabe, und deine noch nicht gesendete Nachricht bleibt, wie sie war.
2. Tipp eine Webadresse ein oder füg sie ein und drück Enter.

Auch dein erster Offizier kann dir einen öffnen, wenn du ihn darum bittest, mit der Adresse, die du ihm genannt hast, im Adressfeld.
Er öffnet sich nur im Fenster von Infinitary auf dem Computer, auf dem dein erster Offizier lebt.

- Nur du siehst die Seite, und die Zeile unter dem Adressfeld sagt es.
  Dein erster Offizier und deine Crewmitglieder können sie weder lesen noch nutzen, nichts davon kommt ins Protokoll einer Aufgabe, und deine anderen Computer und Telefone zeigen sie nicht.
- Er öffnet sich bei nichts angemeldet, ohne etwas aus deinem eigenen Browser.
- Auf einer Website, für die dieser Computer eine Anmeldung behält, meldet **Meine Anmeldung nutzen** die Seite an.
  Das geschieht nie von selbst.
- **Meine Anmeldung behalten** behält deine Anmeldung bei dieser Website auf diesem Computer, unter [Angemeldete Websites](#signed-in-sites).
  Spätere Aufgaben fragen dich, bevor sie sie nutzen, außer du hast ihnen schon erlaubt, diese Website ohne Nachfrage zu nutzen.
  Entfernst du diese Website unter „Angemeldete Websites“, während der Browser ihre Anmeldung nutzt oder behält, schließt sich der Browser.
- Mit „Ausblenden“ oder Esc legst du ihn weg, während die Seite weiterläuft, und **Browser öffnen** holt ihn zurück.
- **Browser schließen** schließt ihn, und sein Verlauf und die Anmeldungen, die du nicht behalten hast, verschwinden mit ihm.
  Auch wenn du das Fenster von Infinitary schließt, die App beendest oder seine Seite abstürzt, wird er geschlossen.
- „Ausblenden“ und **Browser schließen** bringen dich dorthin zurück, wo du ihn geöffnet hast, etwa zu einem Bereich der Einstellungen.

**Einem Crewmitglied geben** in der Zeile unter dem Adressfeld übergibt die Arbeit an der Seite einem Crewmitglied.
Schreib, was das Crewmitglied tun soll, wähl ein neues Crewmitglied oder eines, das schon an einer Aufgabe arbeitet, und drück **Geben** oder Enter.
Eine Aufgabe, die schon einen offenen Browser hat oder auf einem anderen Computer läuft, wird nicht angeboten.

- Die Seite bleibt privat und für dich offen: Das Crewmitglied bekommt nie die Seite selbst.
- Das Crewmitglied öffnet eine saubere Seite an der Adresse, die du bestätigst und die den Teil nach `?` oder `#` weglässt; sie trägt keine Anmeldungen und keine gespeicherten Daten dieser Seite mit.
  Ein Crewmitglied, das schon an einer Aufgabe arbeitet, öffnet sie im eigenen Browser dieser Aufgabe, wo eine Anmeldung gelten kann, die du dieser Aufgabe erlaubt hast.
- Das Protokoll der Aufgabe behält deine Worte mit der Adresse der sauberen Seite, nie den Titel der Seite.
- Das Crewmitglied sendet, kauft oder verschickt auf der Seite nie etwas, das zählt: Es hält beim letzten Schritt an und fragt dich.

Um deinem ersten Offizier von der Seite zu erzählen, schreib es selbst in deine Nachricht.
Auf einem Computer läuft jeweils ein Browser nur für dich, und er zählt zu den vier Aufgabenbrowsern dieses Computers.
Ein Download fragt dich, wo er gespeichert werden soll, landet nur dort und bleibt, nachdem du den Browser geschlossen hast.

## Lesezeichen und Verlauf importieren {#import-your-bookmarks-and-history}

Vorerst ist der Import auf keinem Computer verfügbar, und die Einstellungen sagen das.
Andere Programme, die du startest, auch die deiner Crew, können Infinitary noch dasselbe fragen wie sein Fenster, also bliebe Importiertes nicht außerhalb ihrer Reichweite.

Sobald er verfügbar ist, übernimmt er deine Lesezeichen und deinen Verlauf aus einem anderen Browser, damit das Adressfeld eines Browsers hier sie vorschlägt, während du tippst.

1. Öffne [Einstellungen → Allgemein](/de/settings/#general) und such **Aus einem anderen Browser importieren**.
2. Wähl den Browser, aus dem sie stammen.
   Der Abschnitt sagt, wie du sie dort exportierst: Safari exportiert Lesezeichen und Verlauf in einer ZIP-Datei, Chrome, Edge, Firefox und Zen nur Lesezeichen.
3. Drück **Exportdatei wählen …** und wähl die Datei.
4. Markiere, was importiert werden soll, denn anfangs ist nichts markiert, und drück dann **Importieren**.

- Sie bleiben auf diesem Computer und erscheinen nur in seinem Infinitary-Fenster: Dein erster Offizier, Crewmitglieder, deine anderen Computer und Telefone lesen sie nie.
- Gespeicherte Passwörter und Zahlungskarten werden nie importiert, und Cookies und Erweiterungen sind noch nicht verfügbar.
- Importierst du dieselbe Datei noch einmal, kommt nichts doppelt hinzu.
- **Entfernen** nimmt einen Import weg, und **Alle entfernen** löscht alles Importierte.
- Während du in ein Adressfeld tippst, bewegen die Pfeiltasten dich durch die Vorschläge, Enter öffnet den markierten, und Escape schließt die Liste.
