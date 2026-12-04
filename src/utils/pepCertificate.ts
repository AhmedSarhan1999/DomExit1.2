import { apiClient, ApiError } from '../services/apiClient';
import { showDownloadToast } from './downloadManager';
import { extractApiErrorMessage } from './globalToast';

export function formatPepChannelRu(channel?: string, verificationMethod?: string): string {
  const ch = String(channel || '').toLowerCase();
  const vm = String(verificationMethod || '').toLowerCase();
  if (ch === 'both' || vm.includes('hybrid')) return 'Email + Telegram OTP';
  if (ch === 'telegram' || vm.includes('telegram')) return 'Telegram OTP';
  return 'Email OTP';
}

function triggerPdfBlobDownload(blob: Blob, fileName: string): void {
  const pdfOnlyBlob = new Blob([blob], { type: 'application/pdf' });
  const url = URL.createObjectURL(pdfOnlyBlob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function downloadPepCertificate(sig: {
  id?: string;
  documentTitle?: string;
  documentType?: string;
  lotCode?: string;
  userName?: string;
  userEmail?: string;
  signedAt?: string;
  documentTextHashSha256?: string;
  docHashSha256?: string;
  deliveryChannel?: string;
  verificationMethod?: string;
  ipHash?: string;
  certificateFileKey?: string;
  pdfKey?: string;
  objectKey?: string;
}): Promise<boolean> {
  const safeLot = String(sig.lotCode || 'doc').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeId = String(sig.id || 'cert').replace(/[^a-zA-Z0-9_-]/g, '_');
  const pdfFileName = `PEP_Certificate_${safeLot}_${safeId}.pdf`;

  if (sig.id) {
    try {
      const pdfBlob = await apiClient.pep.downloadCertificate(sig.id);
      const blobType = String(pdfBlob.type || '').toLowerCase();
      const head = await pdfBlob.slice(0, 5).text().catch(() => '');
      if (blobType.includes('text/html') || !head.startsWith('%PDF-')) {
        showDownloadToast('Сервер вернул некорректный формат сертификата (ожидался PDF)', 'error');
        return false;
      }
      triggerPdfBlobDownload(pdfBlob, pdfFileName);
      showDownloadToast('Сертификат ПЭП (63-ФЗ, PDF) скачан', 'success');
      return true;
    } catch (err: any) {
      const status = err instanceof ApiError ? err.status : err?.status;
      const errMsg =
        status === 401
          ? 'Требуется авторизация для скачивания сертификата ПЭП.'
          : extractApiErrorMessage(err, 'Не удалось скачать PDF-сертификат ПЭП');
      showDownloadToast(errMsg, 'error');
      return false;
    }
  }

  const remoteKey = sig.certificateFileKey || sig.pdfKey || sig.objectKey;
  if (remoteKey) {
    try {
      const presign = await apiClient.get<{ url?: string; downloadUrl?: string }>(
        `/api/storage/presign-download?key=${encodeURIComponent(remoteKey)}&lotCode=${encodeURIComponent(
          sig.lotCode || ''
        )}&filename=${encodeURIComponent(pdfFileName)}&download=1`,
        {
          headers: { Accept: 'application/pdf, application/json' },
          skipCache: true,
        }
      );
      const targetUrl = presign?.downloadUrl || presign?.url;
      if (targetUrl) {
        const res = await fetch(targetUrl, {
          method: 'GET',
          headers: { Accept: 'application/pdf' },
        });
        if (!res.ok) {
          throw new ApiError(res.status, 'Не удалось скачать PDF-сертификат ПЭП');
        }
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) {
          throw new ApiError(502, 'Сервер вернул HTML вместо PDF-сертификата ПЭП');
        }
        const remoteBlob = await res.blob();
        const head = await remoteBlob.slice(0, 5).text().catch(() => '');
        if (!ct.includes('application/pdf') && !head.startsWith('%PDF-')) {
          throw new ApiError(502, 'Сервер вернул некорректный формат сертификата (ожидался PDF)');
        }
        triggerPdfBlobDownload(remoteBlob, pdfFileName);
        showDownloadToast('Сертификат ПЭП (63-ФЗ, PDF) скачан', 'success');
        return true;
      }
    } catch (err: any) {
      const status = err instanceof ApiError ? err.status : err?.status;
      const errMsg =
        status === 401
          ? 'Требуется авторизация для скачивания сертификата ПЭП.'
          : extractApiErrorMessage(err, 'Не удалось скачать сертификат ПЭП');
      showDownloadToast(errMsg, 'error');
      return false;
    }
  }

  showDownloadToast('Сертификат ПЭП (PDF) ещё не сформирован на сервере', 'error');
  return false;
}
