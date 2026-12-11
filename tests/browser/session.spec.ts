import { test, expect } from "@playwright/test";
import { code, open, songOf, write } from "./helpers.ts";

test("a reload keeps the open song, its unsaved edit and the intensity", async ({
  page,
}) => {
  await open(page);

  // Open a song other than the one the editor starts on.
  await page.locator("#open-library").click();
  const second = page.locator(".song").nth(1).getByText("Astra");
  const id = (await second.getAttribute("data-example"))!;
  await second.click();
  await expect(page.locator("#filename")).toHaveText(`${id}.music.js`);

  await page.locator("#intensity").fill("30");
  await expect(page.locator("#intensity-value")).toHaveText("30%");

  const edit = songOf(`drums: sound("bd sd")`);
  await write(page, edit);
  await expect(page.locator("#dirty")).toBeVisible();

  await page.reload();
  await expect(page.locator("#compile-state")).toHaveAttribute(
    "data-state",
    /ok|error/,
  );

  // The song, the intensity and the unsaved edit all came back, not just the defaults.
  await expect(page.locator("#filename")).toHaveText(`${id}.music.js`);
  await expect(page.locator("#intensity")).toHaveValue("30");
  await expect(page.locator("#intensity-value")).toHaveText("30%");
  await expect(page.locator("#dirty")).toBeVisible();
  expect(await code(page)).toContain('sound("bd sd")');

  // A draft of an example that has changed since is dropped: the new example shows.
  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem("walzer:session")!);
    for (const draft of Object.values<{ base: string }>(session.drafts))
      draft.base = "an older version";
    localStorage.setItem("walzer:session", JSON.stringify(session));
  });
  await page.reload();
  await expect(page.locator("#filename")).toHaveText(`${id}.music.js`);
  await expect(page.locator("#compile-state")).toHaveAttribute(
    "data-state",
    "ok",
  );
  await expect(page.locator("#dirty")).toBeHidden();
  expect(await code(page)).not.toContain('sound("bd sd")');
});
