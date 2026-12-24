// =============================================================================
// server/uploads.ts — Validación binaria de imágenes, dimensiones y almacenamiento
// =============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AppConfig } from './config.js';
import type { MicciRepository } from './db.js';

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB
export const MIN_IMAGE_DIMENSION = 32;
export const MAX_IMAGE_DIMENSION = 6000;
export const SAFE_UPLOAD_FILENAME_REGEX = /^micci-[0-9]+-[a-f0-9]{16}\.(png|jpg|webp)$/;

export function isValidUploadFilename(filename: string): boolean {
  return SAFE_UPLOAD_FILENAME_REGEX.test(filename);
}

export interface VerifiedImage {
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  ext: 'png' | 'jpg' | 'webp';
  buffer: Buffer;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface StoredMediaPayload {
  mimeType: VerifiedImage['mime'];
  buffer: Buffer;
}

export interface UploadStorageAdapter {
  readonly driverName: string;
  readonly durable: boolean;
  saveImage(image: VerifiedImage): Promise<{ url: string; filename: string; durable: boolean }>;
  loadImage(filename: string): Promise<StoredMediaPayload | null>;
  resolveLocalPath(filename: string): string | null;
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    offset += 2;
    // Marcadores SOF (Start of Frame) que contienen alto y ancho
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (offset + 7 > buf.length) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { width, height };
    }
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2) break;
    offset += segLen;
  }
  return null;
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return null;
  }
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8 ') {
    if (buf.length < 30) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  if (chunk === 'VP8L') {
    if (buf.length < 25) return null;
    const b0 = buf[21];
    const b1 = buf[22];
    const b2 = buf[23];
    const b3 = buf[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  return null;
}

export function validateBase64ImageUpload(dataUrl: unknown): {
  ok: boolean;
  image?: VerifiedImage;
  error?: string;
} {
  if (typeof dataUrl !== 'string') {
    return { ok: false, error: 'Imagen no proporcionada.' };
  }
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) {
    return {
      ok: false,
      error: 'Formato no permitido. Solo se aceptan imágenes PNG, JPG o WEBP.',
    };
  }
  const declaredMime = match[1] as VerifiedImage['mime'];
  const base64Body = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');

  if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: 'La imagen excede el tamaño máximo permitido (4 MB) o está vacía.',
    };
  }

  let detectedMime: VerifiedImage['mime'] | null = null;
  let ext: VerifiedImage['ext'] | null = null;
  let dims: { width: number; height: number } | null = null;

  const pngDims = parsePngDimensions(buffer);
  if (pngDims) {
    detectedMime = 'image/png';
    ext = 'png';
    dims = pngDims;
  } else {
    const jpgDims = parseJpegDimensions(buffer);
    if (jpgDims) {
      detectedMime = 'image/jpeg';
      ext = 'jpg';
      dims = jpgDims;
    } else {
      const webpDims = parseWebpDimensions(buffer);
      if (webpDims) {
        detectedMime = 'image/webp';
        ext = 'webp';
        dims = webpDims;
      }
    }
  }

  if (!detectedMime || !ext || !dims) {
    return {
      ok: false,
      error: 'La firma binaria del archivo no corresponde a una imagen PNG, JPG o WEBP válida.',
    };
  }

  if (detectedMime !== declaredMime) {
    return {
      ok: false,
      error: 'El tipo MIME declarado no coincide con el contenido binario real del archivo.',
    };
  }

  if (
    dims.width < MIN_IMAGE_DIMENSION ||
    dims.height < MIN_IMAGE_DIMENSION ||
    dims.width > MAX_IMAGE_DIMENSION ||
    dims.height > MAX_IMAGE_DIMENSION
  ) {
    return {
      ok: false,
      error: `Dimensiones de imagen fuera de rango (${MIN_IMAGE_DIMENSION}px a ${MAX_IMAGE_DIMENSION}px).`,
    };
  }

  return {
    ok: true,
    image: {
      mime: detectedMime,
      ext,
      buffer,
      width: dims.width,
      height: dims.height,
      sizeBytes: buffer.length,
    },
  };
}

function mimeFromExt(filename: string): VerifiedImage['mime'] {
  if (filename.endsWith('.png')) return 'image/png';
  if (filename.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export function createUploadStorageAdapter(
  config: AppConfig,
  repo: MicciRepository,
): UploadStorageAdapter {
  const uploadsRoot = path.resolve(config.uploadsDir);
  const useMongoMedia = repo.engine === 'mongodb';

  const resolveLocalPath = (filename: string): string | null => {
    if (!isValidUploadFilename(filename)) {
      return null;
    }
    const resolved = path.resolve(uploadsRoot, filename);
    if (!resolved.startsWith(uploadsRoot + path.sep)) {
      return null;
    }
    return resolved;
  };

  if (useMongoMedia) {
    return {
      driverName: 'mongodb_media',
      durable: true,
      async saveImage(image: VerifiedImage) {
        const filename = `micci-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${image.ext}`;
        await repo.saveMediaAsset({
          filename,
          mimeType: image.mime,
          data: image.buffer,
          sizeBytes: image.sizeBytes,
          width: image.width,
          height: image.height,
          createdAt: new Date().toISOString(),
        });
        return {
          url: `/uploads/${filename}`,
          filename,
          durable: true,
        };
      },
      async loadImage(filename: string): Promise<StoredMediaPayload | null> {
        if (!isValidUploadFilename(filename)) return null;
        const asset = await repo.findMediaAssetByFilename(filename);
        if (!asset) return null;
        return {
          mimeType: asset.mimeType,
          buffer: asset.data,
        };
      },
      resolveLocalPath() {
        return null;
      },
    };
  }

  if (config.isProduction) {
    return {
      driverName: 'unavailable',
      durable: false,
      async saveImage() {
        throw new Error(
          'MONGODB_MEDIA_UNAVAILABLE: Se requiere conexión activa a MongoDB para guardar imágenes en producción.',
        );
      },
      async loadImage() {
        return null;
      },
      resolveLocalPath() {
        return null;
      },
    };
  }

  // Respaldo en disco local (.data/uploads/) únicamente en desarrollo/pruebas sin MongoDB activo
  return {
    driverName: 'local_dev',
    durable: false,
    async saveImage(image: VerifiedImage) {
      await fs.mkdir(uploadsRoot, { recursive: true });
      const filename = `micci-${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${image.ext}`;
      const targetPath = resolveLocalPath(filename);
      if (!targetPath) {
        throw new Error('PATH_TRAVERSAL_BLOCKED');
      }
      await fs.writeFile(targetPath, image.buffer, { flag: 'wx' });
      return {
        url: `/uploads/${filename}`,
        filename,
        durable: false,
      };
    },
    async loadImage(filename: string): Promise<StoredMediaPayload | null> {
      if (!isValidUploadFilename(filename)) return null;
      // Primero verificar si existe en el repositorio (media_assets) antes del disco local
      const repoAsset = await repo.findMediaAssetByFilename(filename);
      if (repoAsset) {
        return {
          mimeType: repoAsset.mimeType,
          buffer: repoAsset.data,
        };
      }
      const localPath = resolveLocalPath(filename);
      if (!localPath) return null;
      try {
        const buffer = await fs.readFile(localPath);
        return {
          mimeType: mimeFromExt(filename),
          buffer,
        };
      } catch {
        return null;
      }
    },
    resolveLocalPath,
  };
}
