import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  code,
  meterAudio,
  open,
  peak,
  playing,
  ready,
  songOf,
  timelinePixels,
  write,
} from "./helpers.ts";

test.beforeEach(({ page }) => meterAudio(page));

test("plays, stops and exports one loop plus its tail as WAV, and the score as JSON", async ({
  page,
}) => {
  const errors: string[] = [];
  await open(page, errors);
  // One bar per second: a 1 s loop of four notes with a long release.
  await write(
    page,
    songOf(`keys: note("c4 e4 g4 c5").sound("triangle").release(0.5)`),
  );
  await expect(page.locator("#duration")).toHaveText("0:01");
  await playing(page);
  await expect(page.locator("#status")).toHaveText(/^Playing\./);
  await expect(page.locator("#loop-count")).not.toHaveText("1", {
    timeout: 10000,
  });
  await page.locator("#stop").click();
  await expect(page.locator("#position")).toHaveText("0:00");
  await expect.poll(() => peak(page)).toBeLessThan(0.0001);

  const downloaded = page.waitForEvent("download");
  await page.locator("#export-wav").click();
  const download = await downloaded;
  const path = "artifacts/browser/export.wav";
  await download.saveAs(path);
  const data = await readFile(path);
  expect(data.toString("ascii", 0, 4)).toBe("RIFF");
  expect(data.readUInt16LE(22)).toBe(2);
  expect(data.readUInt32LE(24)).toBe(48000);
  const frames = (data.length - 44) / 4;
  // One loop plus the last note's release ringing out.
  expect(frames).toBeGreaterThan(1.4 * 48000);
  expect(frames).toBeLessThan(3 * 48000);
  let loud = 0,
    tail = 0;
  for (let i = 0; i < frames; i++) {
    const v = Math.abs(data.readInt16LE(44 + i * 4));
    if (i < 48000) loud = Math.max(loud, v);
    else if (i < 48000 + 4800) tail = Math.max(tail, v);
  }
  expect(loud).toBeGreaterThan(1000);
  expect(tail).toBeGreaterThan(50);
  await expect(page.locator("#status")).toContainText("WAV ready");

  const json = page.waitForEvent("download");
  await page.locator("#export-score").click();
  const file = await json;
  await file.saveAs("artifacts/browser/score.json");
  const score = JSON.parse(
    await readFile("artifacts/browser/score.json", "utf8"),
  );
  expect(score.version).toBe(2);
  expect(score.events).toHaveLength(4);
  expect(errors).toEqual([]);
});

test("intensity changes the actual audio amplitude and the timeline", async ({
  page,
}) => {
  await open(page);
  await write(
    page,
    songOf(
      `0.5: { lead: note("c4").slow(4).sound("sine").sustain(0.7) }`,
      "bpm: 120, bars: 4",
    ),
  );
  // The slider marks where the layer comes in; below it the timeline draws the layer
  // faded out.
  await expect(page.locator("#intensity-marks > *")).toHaveCount(1);
  await ready(page);
  const shown = await timelinePixels(page);
  await page.locator("#intensity").fill("0");
  await expect.poll(() => timelinePixels(page)).not.toBe(shown);
  await page.locator("#play").click();
  await expect(page.locator("#status")).toContainText("Playing");
  await expect.poll(() => peak(page)).toBeLessThan(0.0001);
  await page.locator("#intensity").fill("100");
  await expect.poll(() => peak(page)).toBeGreaterThan(0.01);
  await page.locator("#intensity").fill("0");
  await expect.poll(() => peak(page)).toBeLessThan(0.0001);
  await page.locator("#stop").click();
});

test("per-track mute and solo silence tracks live without rewriting the code", async ({
  page,
}) => {
  const errors: string[] = [];
  await open(page, errors);
  const song = songOf(
    `low: note("a3").sound("sine").sustain(1).gain(0.5), high: note("a6").sound("sine").sustain(1).gain(0.5)`,
    "bpm: 120, bars: 1",
  );
  await write(page, song);
  await ready(page);

  /** Hann-windowed DFT magnitude (dB) at `hz` from the live output PCM. */
  const toneDb = (hz: number) =>
    page.evaluate((freq) => {
      const meters = (window as typeof window & { meters: AnalyserNode[] })
        .meters;
      let best = -Infinity;
      for (const m of meters) {
        if (m.context.state !== "running") continue;
        const data = new Float32Array(m.fftSize);
        m.getFloatTimeDomainData(data);
        const n = data.length,
          step = (2 * Math.PI * freq) / m.context.sampleRate;
        let re = 0,
          im = 0;
        for (let i = 0; i < n; i++) {
          const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
          const s = data[i]! * w;
          re += s * Math.cos(step * i);
          im -= s * Math.sin(step * i);
        }
        const db = 20 * Math.log10((4 * Math.hypot(re, im)) / n + 1e-12);
        if (db > best) best = db;
      }
      return best;
    }, hz);

  const lowMute = page.getByRole("button", { name: "Mute low" });
  const highMute = page.getByRole("button", { name: "Mute high" });
  const lowSolo = page.getByRole("button", { name: "Solo low" });
  const highSolo = page.getByRole("button", { name: "Solo high" });
  const lowLane = page.locator(".lane-label").nth(0);
  const highLane = page.locator(".lane-label").nth(1);

  await playing(page);
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeGreaterThan(-35);
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeGreaterThan(-35);

  // Mute low: silences 220 Hz, keeps 1760 Hz, dims the timeline, leaves code untouched.
  const beforePixels = await timelinePixels(page);
  await lowMute.click();
  await expect(lowMute).toHaveAttribute("aria-pressed", "true");
  await expect(lowLane).toHaveClass(/is-silenced/);
  await expect.poll(() => timelinePixels(page)).not.toBe(beforePixels);
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeLessThan(-60);
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeGreaterThan(-35);
  expect(await code(page)).toBe(song);

  // Muting both tracks produces complete silence.
  await highMute.click();
  await expect.poll(() => peak(page), { timeout: 5000 }).toBeLessThan(0.0001);
  await highMute.click();
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeGreaterThan(-35);

  // Solo low while muted: solo overrides mute so only 220 Hz plays.
  await lowSolo.click();
  await expect(lowSolo).toHaveAttribute("aria-pressed", "true");
  await expect(lowLane).not.toHaveClass(/is-silenced/);
  await expect(highLane).toHaveClass(/is-silenced/);
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeGreaterThan(-35);
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeLessThan(-60);

  // Clicking solo on low again restores the previous mix (low stays muted, high plays).
  await lowSolo.click();
  await expect(lowSolo).toHaveAttribute("aria-pressed", "false");
  await expect(lowMute).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeLessThan(-60);
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeGreaterThan(-35);

  // Unmute low, then solo high and verify a live code edit preserves solo across hand-over.
  await lowMute.click();
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeGreaterThan(-35);
  await highSolo.click();
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeLessThan(-60);
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeGreaterThan(-35);

  await write(
    page,
    songOf(
      `low: note("a3").sound("sine").sustain(1).gain(0.6), high: note("a6").sound("sine").sustain(1).gain(0.5)`,
      "bpm: 120, bars: 1",
    ),
  );
  await expect(page.locator("#compile-state")).toHaveText(/live from bar/, {
    timeout: 5000,
  });
  await expect.poll(() => toneDb(220), { timeout: 3000 }).toBeLessThan(-60);
  await expect.poll(() => toneDb(1760), { timeout: 3000 }).toBeGreaterThan(-35);

  // Clicking solo on high again restores both tracks.
  await highSolo.click();
  await expect.poll(() => toneDb(220), { timeout: 5000 }).toBeGreaterThan(-35);
  await expect.poll(() => toneDb(1760), { timeout: 5000 }).toBeGreaterThan(-35);

  await page.locator("#stop").click();
  expect(errors).toEqual([]);
});

test("errors name their line; warnings show in the status line", async ({
  page,
}) => {
  const errors: string[] = [];
  await open(page, errors);
  const broken = (part: string) =>
    `// A song.\nconst lead = ${part};\nexport default song({ bars: 1 }, { lead });`;
  await page.locator("#editor").fill(broken(`note("[c4 e4")`));
  await expect(page.locator("#editor-error")).toContainText("Line 2");
  await page.locator("#play").click();
  await expect(page.locator("#status")).toContainText("Line 2");
  await expect(page.locator("#play")).toHaveAttribute("data-state", "idle");
  await page.locator("#editor").fill(broken(`note("c4").foo(3)`));
  await expect(page.locator("#editor-error")).toContainText("Line 2");
  // Unknown sounds compile with a warning and play as a sine.
  await write(page, songOf(`lead: sound("nosuchsound*2")`));
  await expect(page.locator("#status")).toContainText(
    'Unknown sound "nosuchsound"',
  );
  await playing(page);
  await expect(page.locator("#status")).toContainText(
    'Playing. ⚠ Unknown sound "nosuchsound"',
  );
  await page.locator("#stop").click();
  expect(errors).toEqual([]);
});
