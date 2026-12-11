import { test } from "node:test";
import assert from "node:assert/strict";
import { TrackMixer } from "../src/ui/mixer.ts";

const tracks = ["sub", "pad", "seq", "drip"];

test("mute toggles individual tracks without affecting others", () => {
  const mixer = new TrackMixer();
  assert.deepEqual([...mixer.silencedTracks(tracks)], []);

  assert.equal(mixer.toggleMute("drip"), true);
  assert.equal(mixer.isMuted("drip"), true);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["drip"]);

  assert.equal(mixer.toggleMute("pad"), true);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["pad", "drip"]);

  assert.equal(mixer.toggleMute("drip"), false);
  assert.equal(mixer.isMuted("drip"), false);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["pad"]);
});

test("solo isolates one track and clicking it again restores the previous mix", () => {
  const mixer = new TrackMixer();
  mixer.toggleMute("drip");

  // Soloing seq silences every other track while preserving drip's mute state.
  assert.equal(mixer.toggleSolo("seq", false, tracks), true);
  assert.equal(mixer.isSoloed("seq"), true);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["sub", "pad", "drip"]);

  // Clicking solo on another track switches exclusive solo to that track.
  assert.equal(mixer.toggleSolo("pad", false, tracks), true);
  assert.equal(mixer.isSoloed("seq"), false);
  assert.equal(mixer.isSoloed("pad"), true);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["sub", "seq", "drip"]);

  // Clicking solo again clears solo and restores the prior mix (drip still muted).
  assert.equal(mixer.toggleSolo("pad", false, tracks), false);
  assert.equal(mixer.hasSolo(tracks), false);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["drip"]);
});

test("solo overrides mute on the soloed track, and muting a soloed track silences it", () => {
  const mixer = new TrackMixer();
  mixer.toggleMute("drip");

  // Soloing a muted track makes only that track audible.
  mixer.toggleSolo("drip", false, tracks);
  assert.equal(mixer.isSilenced("drip", tracks), false);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["sub", "pad", "seq"]);

  // Unsoloing returns it to muted.
  mixer.toggleSolo("drip", false, tracks);
  assert.equal(mixer.isMuted("drip"), true);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["drip"]);

  // Muting a soloed track clears its solo so it becomes muted.
  mixer.toggleSolo("seq", false, tracks);
  assert.equal(mixer.toggleMute("seq"), true);
  assert.equal(mixer.isSoloed("seq"), false);
  assert.equal(mixer.isMuted("seq"), true);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["seq", "drip"]);
});

test("additive solo, removed tracks, and reset", () => {
  const mixer = new TrackMixer();
  mixer.toggleSolo("sub", false, tracks);
  mixer.toggleSolo("seq", true, tracks);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["pad", "drip"]);

  // Removing every soloed track from the song must not silence remaining tracks.
  assert.equal(mixer.hasSolo(["pad", "drip"]), false);
  assert.deepEqual([...mixer.silencedTracks(["pad", "drip"])], []);

  // Plain-clicking one of multiple soloed tracks isolates it.
  mixer.toggleSolo("seq", false, tracks);
  assert.deepEqual([...mixer.silencedTracks(tracks)], ["sub", "pad", "drip"]);

  // Reset clears both mute and solo.
  mixer.toggleMute("pad");
  mixer.reset();
  assert.equal(mixer.isMuted("pad"), false);
  assert.equal(mixer.hasSolo(tracks), false);
  assert.deepEqual([...mixer.silencedTracks(tracks)], []);
});
