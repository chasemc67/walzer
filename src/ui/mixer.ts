/**
 * Live per-track mute and solo state for the editor's mixer, keyed by track name so
 * state follows tracks across live code edits.
 *
 * Solo is exclusive on a plain click (leaving only the clicked track audible; clicking
 * it again restores the previous mix, including any muted tracks) and additive when
 * requested (Shift-click). Solo overrides mute on the soloed track so soloing a muted
 * track still auditions it while preserving its mute state for when solo is cleared.
 */
export class TrackMixer {
  private muted = new Set<string>();
  private soloed = new Set<string>();

  isMuted(track: string): boolean {
    return this.muted.has(track);
  }

  isSoloed(track: string): boolean {
    return this.soloed.has(track);
  }

  /** True when at least one track present in `tracks` is soloed. */
  hasSolo(tracks: readonly string[]): boolean {
    return tracks.some((name) => this.soloed.has(name));
  }

  /** True when `track` should be silent given the current mute/solo state. */
  isSilenced(track: string, tracks: readonly string[]): boolean {
    if (this.hasSolo(tracks)) return !this.soloed.has(track);
    return this.muted.has(track);
  }

  /** Every track in `tracks` that is currently silent. */
  silencedTracks(tracks: readonly string[]): Set<string> {
    const out = new Set<string>();
    const hasSolo = this.hasSolo(tracks);
    for (const name of tracks)
      if (hasSolo ? !this.soloed.has(name) : this.muted.has(name))
        out.add(name);
    return out;
  }

  /** Toggle mute on `track`. Muting a soloed track also clears its solo so it goes silent. */
  toggleMute(track: string): boolean {
    if (this.muted.has(track)) {
      this.muted.delete(track);
      return false;
    }
    this.muted.add(track);
    this.soloed.delete(track);
    return true;
  }

  /**
   * Toggle solo on `track`. Plain click solos only `track` (or clears solo if `track`
   * is the only soloed track); `additive` toggles `track` alongside other soloed tracks.
   */
  toggleSolo(
    track: string,
    additive = false,
    tracks?: readonly string[],
  ): boolean {
    if (additive) {
      if (this.soloed.has(track)) {
        this.soloed.delete(track);
        return false;
      }
      this.soloed.add(track);
      return true;
    }
    const active = tracks
      ? tracks.filter((name) => this.soloed.has(name))
      : [...this.soloed];
    if (active.length === 1 && active[0] === track) {
      this.soloed.clear();
      return false;
    }
    this.soloed.clear();
    this.soloed.add(track);
    return true;
  }

  reset() {
    this.muted.clear();
    this.soloed.clear();
  }
}
