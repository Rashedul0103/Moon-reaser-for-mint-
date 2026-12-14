import type { IconConfig } from './debBuilder';

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawIconToCanvas(canvas: HTMLCanvasElement, icon: IconConfig): void {
  const size = canvas.width;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, size, size);

  const pad = size * 0.06;
  const boxSize = size - pad * 2;
  const radius = size * 0.22;

  const grad = ctx.createLinearGradient(pad, pad, size - pad, size - pad);
  grad.addColorStop(0, icon.surfaceColor);
  grad.addColorStop(1, icon.accentColor);

  drawRoundedRect(ctx, pad, pad, boxSize, boxSize, radius);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = Math.max(2, size * 0.015);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.stroke();

  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const cx = size / 2;
  const cy = size / 2;
  const s = size / 256;

  if (icon.glyph === 'mint-leaf') {
    ctx.lineWidth = 14 * s;
    ctx.beginPath();
    ctx.moveTo(cx - 52 * s, cy + 44 * s);
    ctx.quadraticCurveTo(cx - 54 * s, cy - 42 * s, cx + 48 * s, cy - 50 * s);
    ctx.quadraticCurveTo(cx + 52 * s, cy + 42 * s, cx - 52 * s, cy + 44 * s);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - 52 * s, cy + 44 * s);
    ctx.quadraticCurveTo(cx - 4 * s, cy + 2 * s, cx + 22 * s, cy - 24 * s);
    ctx.stroke();
  } else if (icon.glyph === 'terminal') {
    ctx.lineWidth = 14 * s;
    drawRoundedRect(ctx, cx - 58 * s, cy - 44 * s, 116 * s, 88 * s, 14 * s);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - 32 * s, cy - 14 * s);
    ctx.lineTo(cx - 12 * s, cy + 4 * s);
    ctx.lineTo(cx - 32 * s, cy + 20 * s);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx + 2 * s, cy + 20 * s);
    ctx.lineTo(cx + 30 * s, cy + 20 * s);
    ctx.stroke();
  } else if (icon.glyph === 'window') {
    ctx.lineWidth = 13 * s;
    drawRoundedRect(ctx, cx - 58 * s, cy - 46 * s, 116 * s, 92 * s, 14 * s);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 58 * s, cy - 18 * s);
    ctx.lineTo(cx + 58 * s, cy - 18 * s);
    ctx.stroke();

    ctx.fillRect(cx - 38 * s, cy + 4 * s, 32 * s, 22 * s);
    ctx.fillRect(cx + 6 * s, cy + 4 * s, 32 * s, 22 * s);
  } else if (icon.glyph === 'globe') {
    ctx.lineWidth = 12 * s;
    ctx.beginPath();
    ctx.arc(cx, cy, 52 * s, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(cx, cy, 24 * s, 52 * s, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - 52 * s, cy);
    ctx.lineTo(cx + 52 * s, cy);
    ctx.stroke();
  } else if (icon.glyph === 'gear') {
    ctx.lineWidth = 14 * s;
    for (let i = 0; i < 8; i++) {
      const angle = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * 34 * s, cy + Math.sin(angle) * 34 * s);
      ctx.lineTo(cx + Math.cos(angle) * 54 * s, cy + Math.sin(angle) * 54 * s);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, 28 * s, 0, Math.PI * 2);
    ctx.fillStyle = icon.surfaceColor;
    ctx.fill();
    ctx.stroke();
  } else {
    // 'box' with custom monogram label
    const letter = (icon.label.trim() || 'M').slice(0, 2).toUpperCase();
    ctx.font = `700 ${Math.round(84 * s)}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, cx, cy + 4 * s);
  }

  ctx.restore();
}

export async function renderIconToPngBytes(icon: IconConfig): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;

  if (icon.mode === 'uploaded' && icon.uploadedDataUrl) {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode uploaded icon image.'));
      el.src = icon.uploadedDataUrl!;
    });

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 256, 256);
      const scale = Math.min(256 / img.width, 256 / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.drawImage(img, (256 - w) / 2, (256 - h) / 2, w, h);
    }
  } else {
    drawIconToCanvas(canvas, icon);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('Failed to encode icon PNG.'));
    }, 'image/png');
  });

  const arrayBuffer = await blob.arrayBuffer();
  return new Uint8Array(arrayBuffer);
}
