import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { closeSite } from "./taskBrowser";
import { runFromSearch } from "./windowKeys";

const FORM = `<!doctype html><title>Account details</title><style>
body { margin: 0; padding: 28px; color: #182734; background: #f0f4f5; font: 16px system-ui; }
#receipt { position: fixed; inset: 0 auto auto 0; width: 16px; height: 16px; background: #188433; }
label { display: block; } input { position: absolute; top: 112px; left: 200px; }
select { position: absolute; top: 146px; left: 200px; }
</style><span id="receipt" aria-hidden="true"></span><h1>Account details</h1>
<p>Sign in to change your account details.</p><label>Verification code <input autocomplete="off"></label>
<label>Region <select><option>United Kingdom</option><option>France</option></select></label>
<script>
const code = document.querySelector('input'), region = document.querySelector('select');
function update() { receipt.style.background = code.value === '2468' && region.value === 'France' ? '#c81128' : '#188433'; }
code.addEventListener('input', update);
region.addEventListener('change', update);
</script>`;

// #928: a Retina canvas needs extra pixels without moving the page's hit targets.
test("a resting task-browser frame is sharper without moving the form", async () => {
  const site = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(FORM);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  if (!address || typeof address === "string") throw new Error("The test form did not listen");
  try {
    const { app, page, close } = await launchApp({ withMockProvider: true, deviceScaleFactor: 2 });
    try {
      await resizeWindow(app, page, { width: 1280, height: 900 });
      await runFromSearch(app, page, "browser.open");
      const view = page.locator("[data-task-browser][data-browser-state=captain]");
      const addressField = view.getByRole("textbox", { name: m.cardBrowserAddress(), exact: true });
      await addressField.fill(`http://127.0.0.1:${address.port}/`);
      await addressField.press("Enter");
      const canvas = view.locator("canvas");
      const reading = () =>
        canvas.evaluate((node: HTMLCanvasElement) => {
          const css = node.getBoundingClientRect();
          const [pageWidth = 0, pageHeight = 0] = (node.dataset.browserFrameSize ?? "")
            .split("x")
            .map(Number);
          const pixel = node.getContext("2d")?.getImageData(3, 3, 1, 1).data;
          return {
            css: { width: css.width, height: css.height },
            width: node.width,
            pageWidth,
            pageHeight,
            red: pixel?.[0] ?? 0,
            green: pixel?.[1] ?? 0,
          };
        });
      await expect
        .poll(async () => {
          const frame = await reading();
          return frame.pageWidth > 0 && frame.green > frame.red + 70
            ? frame.width / frame.pageWidth
            : 0;
        })
        .toBeGreaterThan(1.5);
      const before = await reading();
      await canvas.click({
        position: {
          x: (220 * before.css.width) / before.pageWidth,
          y: (119 * before.css.height) / before.pageHeight,
        },
      });
      for (const digit of "2468") await page.keyboard.press(digit);
      await canvas.click({
        position: {
          x: (235 * before.css.width) / before.pageWidth,
          y: (156 * before.css.height) / before.pageHeight,
        },
      });
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect
        .poll(async () => {
          const frame = await reading();
          return frame.red > 2 * frame.green;
        })
        .toBe(true);
      const after = await reading();
      expect(after.css).toEqual(before.css);
      expect([after.pageWidth, after.pageHeight]).toEqual([before.pageWidth, before.pageHeight]);
    } finally {
      await close();
    }
  } finally {
    await closeSite(site);
  }
});
