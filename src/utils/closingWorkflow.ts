import { ClosingStepId } from '../types';

export interface ClosingStepDef {
  id: ClosingStepId;
  num: number;
  percent: number;
  shortTitle: string;
  title: string;
  description: string;
}

export const CLOSING_STEPS_6: ClosingStepDef[] = [
  {
    id: 'pep_reservation',
    num: 1,
    percent: 15,
    shortTitle: '1. ПЭП и бронь',
    title: 'Подписание ПЭП (NDA + Оферта 2.5%) и Бронирование',
    description: 'Проверка электронных подписей ПЭП 63-ФЗ покупателя (NDA и Оферта 2.5%).',
  },
  {
    id: 'developer_consent',
    num: 2,
    percent: 35,
    shortTitle: '2. Застройщик и ДДУ',
    title: 'Согласие застройщика и проект договора цессии',
    description: 'Загрузка проекта договора уступки и письма согласия застройщика в S3.',
  },
  {
    id: 'notary_and_sbr',
    num: 3,
    percent: 55,
    shortTitle: '3. Нотариус и СБР',
    title: 'Нотариальное согласие и открытие СБР / Аккредитива',
    description: 'Реквизиты счёта СБР/аккредитива, квитанция депонирования в S3 и согласие супруга.',
  },
  {
    id: 'rosreestr_filing',
    num: 4,
    percent: 75,
    shortTitle: '4. Росреестр (КУВД)',
    title: 'Подписание (УКЭП) и подача в Росреестр',
    description: 'Номер КУВД Росреестра и фото/видеофиксация подписания в S3 (без Base64).',
  },
  {
    id: 'egrn_and_payout',
    num: 5,
    percent: 90,
    shortTitle: '5. ЕГРН и СБР',
    title: 'Выписка ЕГРН и раскрытие СБР продавцу',
    description: 'Загрузка выписки ЕГРН в S3 и подтверждение перечисления средств продавцу.',
  },
  {
    id: 'platform_fee_and_close',
    num: 6,
    percent: 100,
    shortTitle: '6. Закрытие (2.5%)',
    title: 'Подтверждение сбора DomExit (2.5%) и закрытие сделки',
    description: 'Подтверждение комиссии платформы (с учётом платы застройщику) и архивация.',
  },
];

export function normalizeClosingStepNum(step?: string): number {
  switch (step) {
    case 'pep_reservation':
    case 'curator_review':
      return 1;
    case 'developer_consent':
      return 2;
    case 'notary_and_sbr':
    case 'bank_escrow_deposit':
      return 3;
    case 'rosreestr_filing':
    case 'signing_photos':
      return 4;
    case 'egrn_and_payout':
    case 'bank_funds_release':
      return 5;
    case 'platform_fee_and_close':
    case 'deal_finalized':
      return 6;
    default:
      return 1;
  }
}

export function getClosingProgressPercent(step?: string, signedPepCount?: number): number {
  const num = normalizeClosingStepNum(step);
  if (num === 1 && step !== 'deal_finalized' && typeof signedPepCount === 'number') {
    if (signedPepCount <= 0) return 0;
    if (signedPepCount < 3) return Math.round((signedPepCount / 3) * 15);
    return 15;
  }
  return CLOSING_STEPS_6[num - 1]?.percent ?? 0;
}

const BUYER_NDA_DOC_TYPES = new Set(['nda_viewing_act', 'buyer_nda']);
const BUYER_OFFER_DOC_TYPES = new Set(['buyer_reservation_terms', 'buyer_offer', 'application_offer']);
const SELLER_CONSENT_DOC_TYPES = new Set(['seller_exclusive_consent', 'seller_consent']);

export function filterPartyPepSignatures(
  signatures: any[],
  deal: { buyerId?: string; buyerUserId?: string; sellerId?: string; sellerUserId?: string } | null | undefined,
  lot?: { sellerUserId?: string; sellerId?: string } | null
): {
  ndaSig: any | undefined;
  offerSig: any | undefined;
  sellerSig: any | undefined;
  signedCount: number;
} {
  const buyerIds = new Set(
    [deal?.buyerId, deal?.buyerUserId].map((v) => String(v || '').trim()).filter(Boolean)
  );
  const sellerIds = new Set(
    [deal?.sellerId, deal?.sellerUserId, lot?.sellerUserId, lot?.sellerId]
      .map((v) => String(v || '').trim())
      .filter(Boolean)
  );

  const signed = (signatures || []).filter((s) => s && s.status === 'signed');
  const ndaSig = signed.find((s) => {
    const docType = String(s.documentType || '').trim();
    const sigUserId = String(s.userId || '').trim();
    return BUYER_NDA_DOC_TYPES.has(docType) && buyerIds.size > 0 && buyerIds.has(sigUserId);
  });
  const offerSig = signed.find((s) => {
    const docType = String(s.documentType || '').trim();
    const sigUserId = String(s.userId || '').trim();
    return BUYER_OFFER_DOC_TYPES.has(docType) && buyerIds.size > 0 && buyerIds.has(sigUserId);
  });
  const sellerSig = signed.find((s) => {
    const docType = String(s.documentType || '').trim();
    const sigUserId = String(s.userId || '').trim();
    return SELLER_CONSENT_DOC_TYPES.has(docType) && sellerIds.size > 0 && sellerIds.has(sigUserId);
  });

  const signedCount = (ndaSig ? 1 : 0) + (offerSig ? 1 : 0) + (sellerSig ? 1 : 0);
  return { ndaSig, offerSig, sellerSig, signedCount };
}
