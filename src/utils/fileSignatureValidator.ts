/**
 * Binary File Signature & Magic Bytes Validator (DomExit Shield 3 & Item 14)
 * Inspects raw binary header bytes to prevent disguised executables/scripts (e.g. .exe/.html disguised as .pdf).
 */

export interface ValidationResult {
  valid: boolean;
  detectedType?: string;
  warning?: string;
  error?: string;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_DOC_BYTES = 25 * 1024 * 1024;   // 25 MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Validates a file's binary header (Magic Bytes from first 16 bytes via slice().arrayBuffer())
 * and enforces strict size & extension limits.
 */
export async function validateFileSignature(file: File): Promise<ValidationResult> {
  if (!file || file.size === 0) {
    return {
      valid: false,
      error: 'Файл пуст (0 байт) или поврежден.',
    };
  }

  // 1. Strict Size Checks
  const lowerName = (file.name || '').toLowerCase();
  const mimeType = (file.type || '').toLowerCase();
  const isVideo =
    mimeType.startsWith('video/') ||
    lowerName.endsWith('.mp4') ||
    lowerName.endsWith('.mov') ||
    lowerName.endsWith('.webm');
  const isImage = mimeType.startsWith('image/');
  const maxAllowedBytes = isVideo ? MAX_VIDEO_BYTES : isImage ? MAX_IMAGE_BYTES : MAX_DOC_BYTES;

  if (file.size > maxAllowedBytes) {
    const maxMb = maxAllowedBytes / (1024 * 1024);
    return {
      valid: false,
      error: `Размер файла (${(file.size / (1024 * 1024)).toFixed(1)} МБ) превышает лимит ${maxMb} МБ`,
    };
  }

  // 2. Reject executable & dangerous file extensions immediately
  const dangerousExts = ['.exe', '.sh', '.bat', '.cmd', '.js', '.vbs', '.msi', '.html', '.htm', '.php', '.py', '.svg'];
  if (dangerousExts.some((ext) => lowerName.endsWith(ext))) {
    return {
      valid: false,
      error: `Загрузка исполняемых и скриптовых файлов (${lowerName.split('.').pop()}) строго запрещена политикой безопасности (152-ФЗ)`,
    };
  }

  // 3. Inspect First 16 Binary Magic Bytes directly from ArrayBuffer
  try {
    const headerBuffer = await file.slice(0, 16).arrayBuffer();
    const bytes = new Uint8Array(headerBuffer);

    if (bytes.length < 3) {
      return {
        valid: false,
        error: 'Файл поврежден или имеет недопустимую бинарную сигнатуру. Разрешены только подлинные PDF, JPG, PNG, WebP, DOCX и MP4/MOV.',
      };
    }

    // PDF Magic Bytes: %PDF- (0x25 0x50 0x44 0x46 0x2D)
    if (
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    ) {
      return { valid: true, detectedType: 'application/pdf' };
    }

    // JPEG Magic Bytes: 0xFF 0xD8 0xFF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return { valid: true, detectedType: 'image/jpeg' };
    }

    // PNG Magic Bytes: 0x89 0x50 0x4E 0x47 0x0D 0x0A 0x1A 0x0A
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return { valid: true, detectedType: 'image/png' };
    }

    // WebP Magic Bytes: RIFF....WEBP (0x52 0x49 0x46 0x46 at 0 + 0x57 0x45 0x42 0x50 at 8)
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return { valid: true, detectedType: 'image/webp' };
    }

    // DOCX / ZIP Magic Bytes: 0x50 0x4B 0x03 0x04
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      bytes[2] === 0x03 &&
      bytes[3] === 0x04
    ) {
      return {
        valid: true,
        detectedType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }

    // ISO Base Media File Format: ftyp at offset 4 (0x66 0x74 0x79 0x70) -> MP4 / MOV / HEIC / HEIF
    if (
      bytes.length >= 12 &&
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      // Distinguish HEIC/HEIF brands (heic, heix, hevc, hevx, mif1, msf1) vs video MP4/MOV
      const b8 = bytes[8];
      const b9 = bytes[9];
      const b10 = bytes[10];
      const b11 = bytes[11];
      const isHeic =
        (b8 === 0x68 && b9 === 0x65 && b10 === 0x69 && (b11 === 0x63 || b11 === 0x78)) || // heic / heix
        (b8 === 0x68 && b9 === 0x65 && b10 === 0x76 && (b11 === 0x63 || b11 === 0x78)) || // hevc / hevx
        (b8 === 0x6d && (b9 === 0x69 || b9 === 0x73) && b10 === 0x66 && b11 === 0x31);   // mif1 / msf1

      if (isHeic) {
        return {
          valid: true,
          detectedType: 'image/heic',
          warning: 'Формат HEIC/HEIF: при необходимости сохраните снимок в JPG, PNG или WebP перед публикацией.',
        };
      }

      const isQuickTime = b8 === 0x71 && b9 === 0x74 && b10 === 0x20 && b11 === 0x20; // 'qt  '
      return {
        valid: true,
        detectedType: isQuickTime ? 'video/quicktime' : 'video/mp4',
      };
    }

    // WebM / Matroska EBML Magic Bytes: 0x1A 0x45 0xDF 0xA3
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      return {
        valid: true,
        detectedType: 'video/webm',
      };
    }

    return {
      valid: false,
      error: 'Файл поврежден или имеет недопустимую бинарную сигнатуру. Разрешены только подлинные PDF, JPG, PNG, WebP, DOCX и MP4/MOV/WebM.',
    };
  } catch {
    return {
      valid: false,
      error: 'Ошибка верификации бинарной структуры файла',
    };
  }
}
