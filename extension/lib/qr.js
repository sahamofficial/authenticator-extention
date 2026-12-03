// QR decoding helpers around the bundled jsQR library (loaded as a classic script: window.jsQR).
const MAX_DIM = 3000;
const RETRY_DIM = 1200;

function decodeSource(source, width, height) {
  const largest = Math.max(width, height);
  const scales = [Math.min(1, MAX_DIM / largest)];
  if (largest > RETRY_DIM) scales.push(RETRY_DIM / largest);

  for (const scale of scales) {
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; // transparent PNGs would otherwise turn black
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const result = window.jsQR(data, w, h, { inversionAttempts: 'attemptBoth' });
    if (result?.data) return result.data;
  }
  return null;
}

/** Returns the QR text, or null if no QR code was found. */
export async function decodeQrFromBlob(blob) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error("That file couldn't be read as an image");
  }
  try {
    return decodeSource(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

export async function decodeQrFromDataUrl(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  return decodeQrFromBlob(blob);
}

/** Continuously scans a webcam stream. `onResult(text)` is awaited before scanning resumes. */
export class QrScanner {
  constructor(video, onResult) {
    this.video = video;
    this.onResult = onResult;
    this.stopped = false;
    this.stream = null;
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (this.stopped) {
      this.stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.video.srcObject = this.stream;
    await this.video.play();
    this.loop();
  }

  async loop() {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    while (!this.stopped) {
      await new Promise((r) => setTimeout(r, 200));
      const w = this.video.videoWidth;
      const h = this.video.videoHeight;
      if (this.stopped || !w || !h) continue;
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(this.video, 0, 0, w, h);
      const result = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
      if (result?.data && !this.stopped) await this.onResult(result.data);
    }
  }

  stop() {
    this.stopped = true;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }
}
