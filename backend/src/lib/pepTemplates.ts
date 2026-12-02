import crypto from 'node:crypto';

export type CanonicalPepDocumentType =
  | 'nda_viewing_act'
  | 'seller_exclusive_consent'
  | 'buyer_reservation_terms';

export type PepDocumentType =
  | CanonicalPepDocumentType
  | 'buyer_nda'
  | 'buyer_offer'
  | 'application_offer'
  | 'seller_consent'
  | 'agency_agreement'
  | 'cession_preliminary';

export const VALID_PEP_DOCUMENT_TYPES = new Set<string>([
  'nda_viewing_act',
  'seller_exclusive_consent',
  'buyer_reservation_terms',
  'buyer_nda',
  'buyer_offer',
  'application_offer',
  'seller_consent',
  'agency_agreement',
  'cession_preliminary',
]);

export function normalizePepDocumentType(documentType?: string): CanonicalPepDocumentType {
  const dt = String(documentType || '').trim();
  if (dt === 'seller_consent' || dt === 'seller_exclusive_consent' || dt === 'agency_agreement') {
    return 'seller_exclusive_consent';
  }
  if (
    dt === 'buyer_offer' ||
    dt === 'application_offer' ||
    dt === 'buyer_reservation_terms' ||
    dt === 'cession_preliminary'
  ) {
    return 'buyer_reservation_terms';
  }
  return 'nda_viewing_act';
}

export function isSellerPepDocumentType(documentType?: string): boolean {
  return normalizePepDocumentType(documentType) === 'seller_exclusive_consent';
}

export interface GeneratedPepTemplate {
  documentType: PepDocumentType;
  canonicalDocumentType: CanonicalPepDocumentType;
  documentTitle: string;
  documentVersion: string;
  canonicalText: string;
  documentTextHashSha256: string;
}

export function generatePepDocument(params: {
  documentType: PepDocumentType;
  lotCode: string;
  userEmail: string;
  userName?: string;
  userPhone?: string;
  dateStr?: string;
}): GeneratedPepTemplate {
  const { documentType, lotCode, userEmail, userName = 'Пользователь', dateStr } = params;
  const canonicalDate = dateStr || new Date().toISOString().split('T')[0];
  const version = '1.0';
  const canonicalDocumentType = normalizePepDocumentType(documentType);

  let documentTitle = '';
  let lines: string[] = [];

  if (documentType === 'agency_agreement') {
    documentTitle = 'Агентское поручение продавца на сопровождение уступки (ПЭП 63-ФЗ)';
    lines = [
      `АГЕНТСКОЕ ПОРУЧЕНИЕ ПРОДАВЦА НА СОПРОВОЖДЕНИЕ СДЕЛКИ УСТУПКИ ДДУ`,
      `Код шаблона: agency_agreement`,
      `Идентификатор лота: #${lotCode}`,
      `Версия регламента: ${version}`,
      `Дата формирования: ${canonicalDate}`,
      ``,
      `1. ПРЕДМЕТ ПОРУЧЕНИЯ:`,
      `Принципал (Продавец/Цедент): ${userName} (${userEmail}) поручает платформе DomExit организовать правовой аудит, подбор верифицированного покупателя и сопровождение банковских расчётов по лоту #${lotCode}.`,
      ``,
      `2. ФИНАНСОВЫЕ УСЛОВИЯ:`,
      `2.1. Комиссия платформы с Продавца составляет 0% от суммы возврата вложенных средств.`,
      `2.2. Все банковские и эскроу-процедуры осуществляются через аккредитив / СБР уполномоченного банка с раскрытием после регистрации в Росреестре.`,
      ``,
      `3. ПРАВОВОЙ СТАТУС ПЭП (63-ФЗ):`,
      `Настоящее поручение подписано простой электронной подписью согласно ст. 5 и 9 Федерального закона № 63-ФЗ.`,
    ];
  } else if (documentType === 'cession_preliminary') {
    documentTitle = 'Предварительное соглашение о намерении уступки прав (ПЭП 63-ФЗ)';
    lines = [
      `ПРЕДВАРИТЕЛЬНОЕ СОГЛАШЕНИЕ О НАМЕРЕНИИ ПРИОБРЕТЕНИЯ ПРАВ ПО УСТУПКЕ ДДУ`,
      `Код шаблона: cession_preliminary`,
      `Идентификатор лота: #${lotCode}`,
      `Версия регламента: ${version}`,
      `Дата формирования: ${canonicalDate}`,
      ``,
      `1. СТОРОНЫ И НАМЕРЕНИЕ:`,
      `Покупатель (Цессионарий): ${userName} (${userEmail}) подтверждает намерение заключить договор уступки прав требования по лоту #${lotCode} на условиях 214-ФЗ.`,
      ``,
      `2. ПОРЯДОК БАНКОВСКОГО ЗАКРЫТИЯ:`,
      `2.1. Расчёты производятся через защищённый банковский аккредитив / СБР после согласия застройщика и проверки ЕГРН.`,
      `2.2. Вознаграждение DomExit 2.5% оплачивается покупателем строго после регистрации перехода прав в Росреестре.`,
      ``,
      `3. ПРАВОВОЙ СТАТУС ПЭП (63-ФЗ):`,
      `Подписано простой электронной подписью в соответствии с Федеральным законом № 63-ФЗ.`,
    ];
  } else if (canonicalDocumentType === 'nda_viewing_act') {
    documentTitle = 'Акт просмотра объекта и соглашение о конфиденциальности (ПЭП 63-ФЗ)';
    lines = [
      `СОГЛАШЕНИЕ О КОНФИДЕНЦИАЛЬНОСТИ (NDA) И АКТ ПРОСМОТРА ОБЪЕКТА НЕДВИЖИМОСТИ`,
      `Код шаблона: buyer_nda`,
      `Идентификатор лота: #${lotCode}`,
      `Версия регламента: ${version}`,
      `Дата формирования: ${canonicalDate}`,
      ``,
      `1. СТОРОНЫ И ПРАВОВАЯ ОСНОВА:`,
      `Настоящий документ подписан простой электронной подписью (ПЭП) в соответствии с Федеральным законом № 63-ФЗ «Об электронной подписи» пользователем: ${userName} (${userEmail}).`,
      `Оператором защищенной платформы выступает сервис DomExit (ООО «ДомЭксит»).`,
      ``,
      `2. ОБЯЗАТЕЛЬСТВА О НЕРАЗГЛАШЕНИИ И ЗАЩИТЕ ПЕРСОНАЛЬНЫХ ДАННЫХ (152-ФЗ):`,
      `2.1. Получатель информации (Покупатель/Инвестор) обязуется соблюдать строгую конфиденциальность в отношении сведений о лоте #${lotCode}, персональных данных собственника, характеристиках ДДУ/ДКП и документах правообладателя.`,
      `2.2. Запрет прямого обхода платформы (Anti-Circumvention): Пользователь обязуется не вступать в прямой контакт с продавцом объекта #${lotCode} или его представителями в обход платформы DomExit, а также не передавать полученные материалы третьим лицам.`,
      `2.3. Все переговоры, юридический аудит и проведение безопасных расчетов проводятся исключительно через аккредитованных кураторов DomExit и эскроу-сервисы уполномоченных банков.`,
      ``,
      `3. ЮРИДИЧЕСКАЯ СИЛА ПРОСТОЙ ЭЛЕКТРОННОЙ ПОДПИСИ (ПЭП):`,
      `Стороны признают, что ввод одноразового цифрового кода, направленного на верифицированный Email/Telegram пользователя, признается равнозначным собственноручной подписи на бумажном носителе в силу ст. 5 и ст. 9 Федерального закона № 63-ФЗ.`,
      `Хэш-сумма текста документа фиксируется в неизменяемом распределенном реестре платформы DomExit.`,
    ];
  } else if (canonicalDocumentType === 'seller_exclusive_consent') {
    documentTitle = 'Согласие продавца на уступку, аудит и эскроу-расчёты (ПЭП 63-ФЗ)';
    lines = [
      `СОГЛАСИЕ ПРОДАВЦА НА УСЛОВИЯ УСТУПКИ, АУДИТ И ЭСКРОУ-РАСЧЁТЫ (0% КОМИССИИ)`,
      `Код шаблона: seller_consent`,
      `Идентификатор лота: #${lotCode}`,
      `Версия регламента: ${version}`,
      `Дата формирования: ${canonicalDate}`,
      ``,
      `1. ПРЕДМЕТ СОГЛАСИЯ ПРОДАВЦА:`,
      `Собственник/Цедент: ${userName} (${userEmail}) даёт согласие на проведение независимого аудита юридической чистоты по лоту #${lotCode} (ФССП, ЕФРСБ 127-ФЗ, КАД Арбитраж, Росреестр) и заключение сделки уступки права требования (цессии) через безопасные банковские расчёты (СБР/аккредитив).`,
      ``,
      `2. ФИНАНСОВЫЕ УСЛОВИЯ (0% С ПРОДАВЦА):`,
      `2.1. Комиссия платформы DomExit с продавца составляет строго 0% — брокерское вознаграждение 2.5% оплачивает покупатель.`,
      `2.2. Денежные средства возврата продавцу перечисляются банком напрямую с номинального эскроу-счёта / аккредитива после государственной регистрации уступки в Росреестре.`,
      `2.3. В силу Федерального закона № 152-ФЗ персональные данные продавца защищены и раскрываются покупателю и банку только в контуре сделки.`,
      ``,
      `3. ПОДТВЕРЖДЕНИЕ ПЭП (63-ФЗ):`,
      `Документ заверен простой электронной подписью согласно ст. 5 и 9 Федерального закона № 63-ФЗ.`,
    ];
  } else {
    documentTitle = 'Оферта бронирования и оплаты брокерского сбора 2.5% (ПЭП 63-ФЗ)';
    lines = [
      `ОФЕРТА НА БРОНИРОВАНИЕ ОБЪЕКТА И ОПЛАТУ КОМИССИИ 2.5% ПО ФАКТУ РЕГИСТРАЦИИ`,
      `Код шаблона: buyer_offer`,
      `Идентификатор лота: #${lotCode}`,
      `Версия регламента: ${version}`,
      `Дата формирования: ${canonicalDate}`,
      ``,
      `1. УСЛОВИЯ БРОНИРОВАНИЯ И СДЕЛКИ:`,
      `Покупатель (Цессионарий): ${userName} (${userEmail}) подтверждает акцепт оферты бронирования по лоту #${lotCode} и намерение приобрести права по объекту через безопасные банковские расчеты (СБР Сбер / ВТБ / Банковский аккредитив).`,
      ``,
      `2. БРОКЕРСКИЙ СБОР И ПОРЯДОК ОПЛАТЫ (2.5%):`,
      `2.1. Вознаграждение (Success Fee) сервиса DomExit составляет 2.5% от расчётной базы сделки.`,
      `2.2. Оплата сбора 2.5% производится СТРОГО ПОСЛЕ успешной государственной регистрации договора уступки/ДКП в Управлении Росреестра и раскрытия банковского аккредитива/СБР. Предоплата до регистрации не взимается.`,
      ``,
      `3. ПРАВОВОЙ СТАТУС ПЭП (63-ФЗ):`,
      `Настоящая оферта сформирована в электронном виде и подписана одноразовым кодом ПЭП (ст. 5 и ст. 9 ФЗ № 63-ФЗ). Уникальный SHA-256 хеш сохранён в неизменяемом журнале транзакций.`,
    ];
  }

  const canonicalText = lines.join('\n');
  const documentTextHashSha256 = crypto.createHash('sha256').update(canonicalText, 'utf-8').digest('hex');

  return {
    documentType,
    canonicalDocumentType,
    documentTitle,
    documentVersion: version,
    canonicalText,
    documentTextHashSha256,
  };
}
