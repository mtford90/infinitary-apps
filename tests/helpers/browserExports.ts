import { crc32, deflateRawSync } from "node:zlib";

/**
 * Disposable export files for the browser data import's tests
 * (docs/task-browser.md, "Imported bookmarks and history"), shaped as the
 * browsers write them: Chrome's and Firefox's bookmarks HTML, and Safari's
 * export ZIP as Apple documents it ("Importing data exported from Safari"),
 * with its passwords, payment cards and extensions files beside the
 * bookmarks and history. The secrets planted in those files are made up and
 * let a test prove they never reach what the import keeps.
 */

/** A made-up saved password and card number that must never be kept. */
export const PLANTED_PASSWORD = "harbour-Plaice-7731";
export const PLANTED_CARD = "4000056655665556";

/** Chrome's bookmarks export: a bar folder, an entity in an address, a bookmarklet and an icon. */
export const CHROME_BOOKMARKS = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1733900000" LAST_MODIFIED="1733900100" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks bar</H3>
    <DL><p>
        <DT><A HREF="https://developer.mozilla.org/en-US/docs/Web/HTML" ADD_DATE="1733900001" ICON="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAA">HTML: HyperText Markup Language | MDN</A>
        <DT><A HREF="https://news.ycombinator.com/" ADD_DATE="1733900002">Hacker News</A>
        <DT><A HREF="https://www.bbc.co.uk/weather?area=london&amp;units=c" ADD_DATE="1733900003">BBC Weather &amp; forecasts</A>
        <DT><A HREF="javascript:(function(){alert(document.title)})()" ADD_DATE="1733900004">Show title</A>
    </DL><p>
    <DT><H3 ADD_DATE="1733900010" LAST_MODIFIED="1733900020">Recipes</H3>
    <DL><p>
        <DT><A HREF="https://www.bbcgoodfood.com/recipes/collection/easy-dinner" ADD_DATE="1733900011">Easy dinner recipes</A>
        <DT><A HREF="https://news.ycombinator.com/" ADD_DATE="1733900012">Hacker News</A>
    </DL><p>
</DL><p>
`;

/** Firefox's (and Zen's) bookmarks export: a smart folder, a signed-in address and an unbroken name. */
export const FIREFOX_BOOKMARKS = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<meta http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'none'; img-src data: *; object-src 'none'"></meta>
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks Menu</H1>

<DL><p>
    <DT><A HREF="place:parent=toolbar_____&sort=12&maxResults=10" ADD_DATE="1733800000" LAST_MODIFIED="1733800000">Recently Bookmarked</A>
    <DT><A HREF="https://wiki.archlinux.org/title/Firefox" ADD_DATE="1733800001" LAST_MODIFIED="1733800001" ICON_URI="https://wiki.archlinux.org/favicon.ico">Firefox - ArchWiki</A>
    <DT><A HREF="https://reader:${PLANTED_PASSWORD}@feeds.example.org/private.xml" ADD_DATE="1733800002">Private feed</A>
    <DT><A HREF="https://ja.wikipedia.org/wiki/%E3%83%96%E3%83%A9%E3%82%A6%E3%82%B6" ADD_DATE="1733800003">ブラウザ - Wikipedia</A>
    <DT><A HREF="not a web address">Broken</A>
</DL>
`;

/** Safari's Bookmarks.html, whose Reading List is a folder of its own. */
const SAFARI_BOOKMARKS = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<HTML>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<Title>Bookmarks</Title>
<H1>Bookmarks</H1>
<DT><H3 FOLDED>Favourites</H3>
<DL><p>
<DT><A HREF="https://www.apple.com/uk/">Apple (United Kingdom)</A>
<DT><A HREF="https://github.com/">GitHub</A>
</DL><p>
<DT><H3 FOLDED id="com.apple.ReadingList">Reading List</H3>
<DL><p>
<DT><A HREF="https://www.theverge.com/tech">The Verge tech</A>
</DL><p>
</HTML>
`;

const safariMetadata = (dataType: string) => ({
  browser_name: "Safari",
  browser_version: "18.2",
  data_type: dataType,
  export_time_usec: 1734200000000000,
  schema_version: 1,
});

/** Safari's History.json: a redirect chain, a repeat visit and an address that is not a website. */
export const SAFARI_HISTORY = JSON.stringify({
  metadata: safariMetadata("history"),
  history: [
    {
      url: "http://github.com/",
      time_usec: 1734100000000000,
      destination_url: "https://github.com/",
      destination_time_usec: 1734100000100000,
      visits_count: 1,
      latest_visit_was_http_get: true,
    },
    {
      url: "https://github.com/",
      title: "GitHub",
      time_usec: 1734100000100000,
      source_url: "http://github.com/",
      source_time_usec: 1734100000000000,
      visits_count: 14,
      latest_visit_was_http_get: true,
    },
    {
      url: "https://www.theguardian.com/uk",
      title: "News, sport and opinion from the Guardian's UK edition",
      time_usec: 1734150000000000,
      visits_count: 31,
    },
    {
      url: "https://en.wikipedia.org/wiki/Sourdough",
      title: "Sourdough - Wikipedia",
      time_usec: 1734160000000000,
      visits_count: 2,
      latest_visit_was_load_failure: false,
    },
    {
      url: "file:///Users/someone/Desktop/notes.html",
      time_usec: 1734170000000000,
      visits_count: 1,
    },
  ],
});

const SAFARI_PASSWORDS = `Title,URL,Username,Password,Notes,OTPAuth
github.com,https://github.com/,someone@example.org,${PLANTED_PASSWORD},,
`;

export const SAFARI_PAYMENT_CARDS = JSON.stringify({
  metadata: safariMetadata("payment_cards"),
  payment_cards: [
    {
      card_number: PLANTED_CARD,
      card_name: "Everyday",
      cardholder_name: "A Person",
      card_expiration_month: 12,
      card_expiration_year: 2030,
    },
  ],
});

const SAFARI_EXTENSIONS = JSON.stringify({
  metadata: safariMetadata("extensions"),
  extensions: [
    {
      composed_identifier: "com.1password.safari.extension (2BUA8C4S2C)",
      developer_name: "AgileBits Inc.",
      display_name: "1Password for Safari",
      marketplace_lookup: { store_identifier: "1569813296" },
    },
  ],
});

/** One file stored in a ZIP: deflated unless `stored`. */
type ZipFile = { name: string; text: string; stored?: boolean };

/** A ZIP with each file, local headers then the central directory, as any zip tool writes it. */
export function zipOf(files: readonly ZipFile[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const raw = Buffer.from(file.text, "utf8");
    const data = file.stored ? raw : deflateRawSync(raw);
    const method = file.stored ? 0 : 8;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * Safari's export ZIP as File > Export Browsing Data to File writes it in a
 * German locale, so no file is known by its English name.
 */
export function safariExportZip(): Buffer {
  return zipOf([
    { name: "Safari Export/Lesezeichen.html", text: SAFARI_BOOKMARKS },
    { name: "Safari Export/Verlauf.json", text: SAFARI_HISTORY },
    { name: "Safari Export/Passwörter.csv", text: SAFARI_PASSWORDS },
    { name: "Safari Export/Zahlungskarten.json", text: SAFARI_PAYMENT_CARDS, stored: true },
    { name: "Safari Export/Erweiterungen.json", text: SAFARI_EXTENSIONS },
  ]);
}
