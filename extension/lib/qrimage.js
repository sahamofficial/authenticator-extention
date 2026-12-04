// Draw QR codes onto a canvas (dark on white, whatever the theme, so any scanner can read them).
import qrcode from '../vendor/qrcode-generator.js';

const QUIET_ZONE = 4; // modules of white border the QR spec asks for

/**
 * @param {string} text   ASCII text to encode (otpauth links are percent-encoded, so they qualify)
 * @param {string[]} caption  lines printed under the code
 * @returns {HTMLCanvasElement}
 */
export function qrCanvas(text, caption = [], { ecc = 'M', size = 480 } = {}) {
  const qr = qrcode(0, ecc);
  qr.addData(text, 'Byte');
  qr.make();
  const count = qr.getModuleCount();
  const cell = Math.max(3, Math.floor(size / (count + QUIET_ZONE * 2)));
  const side = cell * (count + QUIET_ZONE * 2);
  const lineHeight = 22;
  const captionHeight = caption.length ? caption.length * lineHeight + 14 : 0;

  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side + captionHeight;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + QUIET_ZONE) * cell, (r + QUIET_ZONE) * cell, cell, cell);
    }
  }
  if (caption.length) {
    ctx.fillStyle = '#13213a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    caption.forEach((line, i) => {
      ctx.font = `${i === 0 ? '600 ' : ''}16px system-ui, "Segoe UI", sans-serif`;
      ctx.fillText(fitText(ctx, line, side - 24), side / 2, side + 2 + i * lineHeight);
    });
  }
  return canvas;
}

function fitText(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > width) t = t.slice(0, -1);
  return `${t}…`;
}

export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't create the image"))), 'image/png'),
  );
}
