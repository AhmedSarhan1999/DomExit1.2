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

function escapeCertHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
      const url = URL.createObjectURL(pdfBlob);
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = url;
      a.download = pdfFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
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
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = targetUrl;
        a.download = pdfFileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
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
