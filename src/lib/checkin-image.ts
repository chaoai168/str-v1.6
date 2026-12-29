import type { CheckinStrings } from './checkin-i18n';

const MAX_EDGE_PX = 1600;
const JPEG_QUALITY = 0.82;
const MIN_BYTES = 1024;
const MAX_BYTES = 8 * 1024 * 1024;

export interface PreparedPassportFile {
  blob: Blob;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
  sizeBytes: number;
  previewUrl: string | null;
  fileName: string;
}

function isHeicFile(file: File): boolean {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  return (
    type === 'image/heic' ||
    type === 'image/heif' ||
    name.endsWith('.heic') ||
    name.endsWith('.heif')
  );
}

async function loadImageSource(file: File): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        close: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement fallback
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode_failed'));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      close: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Downsamples the rendered canvas onto a tiny 64x64 canvas and rejects solid-white,
 * solid-black, or near-zero-variance images (catches failed iOS 48 MP HEIF draws without
 * allocating a full-resolution ImageData buffer).
 */
function isCanvasBlankOrFlat(sourceCanvas: HTMLCanvasElement): boolean {
  try {
    const sample = document.createElement('canvas');
    sample.width = 64;
    sample.height = 64;
    const sCtx = sample.getContext('2d');
    if (!sCtx) return false;
    sCtx.drawImage(sourceCanvas, 0, 0, 64, 64);
    const data = sCtx.getImageData(0, 0, 64, 64).data;

    let minLum = 255;
    let maxLum = 0;
    let nonBlack = 0;
    let nonWhite = 0;

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
      if (r > 4 || g > 4 || b > 4) nonBlack++;
      if (r < 251 || g < 251 || b < 251) nonWhite++;
    }

    // Reject all-black, all-white, or flat single-color canvas (contrast range < 8)
    if (nonBlack < 5 || nonWhite < 5 || maxLum - minLum < 8) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Prepares a guest-selected passport photo or PDF for direct-to-R2 upload:
 * - PDFs: passed directly after 1 KB – 8 MB check.
 * - Images: downscaled to max 1600px long edge, non-blank verified, compressed to JPEG 0.82 (~250–600 KB).
 */
export async function preparePassportFile(file: File, t: CheckinStrings): Promise<PreparedPassportFile> {
  const mime = (file.type || '').toLowerCase();
  const name = file.name || 'passport';

  // 1. PDF path
  if (mime === 'application/pdf' || name.toLowerCase().endsWith('.pdf')) {
    if (file.size < MIN_BYTES) throw new Error(t.errFileTooSmall);
    if (file.size > MAX_BYTES) throw new Error(t.errFileTooLarge);
    return {
      blob: file,
      contentType: 'application/pdf',
      sizeBytes: file.size,
      previewUrl: null,
      fileName: name,
    };
  }

  // 2. Image path
  const isImage = mime.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(name);
  if (!isImage) {
    throw new Error(t.errFileType);
  }

  let source: Awaited<ReturnType<typeof loadImageSource>>;
  try {
    source = await loadImageSource(file);
  } catch {
    if (isHeicFile(file)) {
      throw new Error(t.errHeicUnsupported);
    }
    throw new Error(t.errFileType);
  }

  try {
    if (source.width < 100 || source.height < 100) {
      throw new Error(t.errBlankImage);
    }

    const scale = Math.min(1, MAX_EDGE_PX / Math.max(source.width, source.height));
    const targetW = Math.max(1, Math.round(source.width * scale));
    const targetH = Math.max(1, Math.round(source.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(t.errBlankImage);

    // Paint white background in case source PNG/WebP has transparency
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    source.draw(ctx, targetW, targetH);

    if (isCanvasBlankOrFlat(canvas)) {
      throw new Error(t.errBlankImage);
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', JPEG_QUALITY)
    );
    if (!blob || blob.size < MIN_BYTES) {
      throw new Error(t.errBlankImage);
    }
    if (blob.size > MAX_BYTES) {
      throw new Error(t.errFileTooLarge);
    }

    const previewUrl = URL.createObjectURL(blob);
    return {
      blob,
      contentType: 'image/jpeg',
      sizeBytes: blob.size,
      previewUrl,
      fileName: name.replace(/\.[^.]+$/, '') + '.jpg',
    };
  } finally {
    source.close();
  }
}
