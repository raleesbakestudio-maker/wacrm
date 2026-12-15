/**
 * Convert a browser-recorded Audio Blob (WebM / fragmented MP4 / Ogg) into a
 * standard MP3 (`audio/mpeg`) Blob so Meta WhatsApp Cloud API accepts it
 * reliably across all browsers (Chrome, Safari, Edge, Firefox).
 *
 * Dynamically imports `@breezystack/lamejs` only when sending a voice note so
 * it adds zero bytes to the initial page bundle.
 */
export async function convertAudioBlobToMp3(blob: Blob): Promise<Blob> {
  if (blob.type === "audio/mpeg" || blob.type === "audio/mp3") {
    return blob;
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return blob;

    const ctx = new AudioCtx();
    try {
      const arrayBuf = await blob.arrayBuffer();
      const audioBuf = await ctx.decodeAudioData(arrayBuf);
      const sampleRate = audioBuf.sampleRate;

      // Mix down to mono for crisp, lightweight voice notes
      const length = audioBuf.length;
      const mono = new Int16Array(length);
      const numChannels = audioBuf.numberOfChannels;
      const ch0 = audioBuf.getChannelData(0);
      const ch1 = numChannels > 1 ? audioBuf.getChannelData(1) : null;

      for (let i = 0; i < length; i++) {
        const sample = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
        const clamped = Math.max(-1, Math.min(1, sample));
        mono[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      }

      const { Mp3Encoder } = await import("@breezystack/lamejs");
      const encoder = new Mp3Encoder(1, sampleRate, 64);
      const mp3Chunks: BlobPart[] = [];
      const blockSize = 1152;

      for (let i = 0; i < mono.length; i += blockSize) {
        const chunk = mono.subarray(i, i + blockSize);
        const encoded = encoder.encodeBuffer(chunk);
        if (encoded.length > 0) {
          mp3Chunks.push(new Uint8Array(encoded));
        }
      }

      const flushed = encoder.flush();
      if (flushed.length > 0) {
        mp3Chunks.push(new Uint8Array(flushed));
      }

      if (mp3Chunks.length === 0) return blob;
      return new Blob(mp3Chunks, { type: "audio/mpeg" });
    } finally {
      await ctx.close().catch(() => {});
    }
  } catch (err) {
    console.warn("[audio-to-mp3] conversion failed, falling back to raw blob:", err);
    return blob;
  }
}
