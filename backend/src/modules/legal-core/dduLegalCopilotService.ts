/**
 * backend/src/modules/legal-core/dduLegalCopilotService.ts
 *
 * YandexGPT Pro Legal Copilot for Russian DDU contracts.
 * Analyzes clauses: developer cession consent, penalties, maternal capital, escrow, encumbrances.
 * Generates advisory drafts for the 5 legal audit axes and protection memo under art. 61.2 127-FZ / art. 302 GK RF.
 *
 * Compliance: 152-FZ strictly ru-central1.
 * Human-in-the-Loop: Output is strictly advisory draft. Never auto-approves or marks evaluated: true.
 */

import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getS3Client } from '../../lib/s3Client.js';
import { getYdbClient } from '../../lib/ydbClient.js';
import { getConfig } from '../../lib/config.js';
import { logger } from '../../lib/logger.js';
import { completeJson, GptUsageStats } from './yandexGptClient.js';
import { getOcrJobsForLot } from './ocrQueueService.js';

export interface KeyClauseItem {
  topic: 'developer_consent' | 'penalty' | 'matkap' | 'escrow' | 'encumbrance' | 'other';
  pageNumber: number;
  quote: string;
  riskLevel: 'high' | 'medium' | 'low' | 'info';
  explanationRu: string;
}

export interface SuggestedAxisItem {
  axisId:
    | 'title_encumbrances'
    | 'bankruptcy_debts'
    | 'developer_settlement'
    | 'family_matkap'
    | 'cession_escrow';
  suggestedStatus: 'verified_safe' | 'needs_attention' | 'high_risk';
  draftNoteRu: string;
  pageRefs: number[];
  confidence: number;
}

export interface AiLegalAnalysisRecord {
  id: string;
  lotCode: string;
  ocrJobId: string;
  modelUri: string;
  status: 'completed' | 'failed';
  inputTokens: number;
  outputTokens: number;
  estimatedCostRub: number;
  contractSummaryRu: string;
  developerPenaltyPct?: number;
  developerConsentFeeRub?: number;
  developerConsentRequired: boolean;
  maternalCapitalRisk: 'none' | 'suspected' | 'confirmed';
  encumbranceRisk: 'none' | 'mortgage' | 'arrest' | 'other';
  keyClauses: KeyClauseItem[];
  suggestedAxes: SuggestedAxisItem[];
  draftProtectionMemo612Ru: string;
  missingDocsRecommendationRu: string[];
  createdBy: string;
  createdAt: string;
  isCached?: boolean;
}

interface RawOcrTranscriptPage {
  pageNumber: number;
  fullText: string;
}

interface RawOcrTranscript {
  jobId: string;
  lotCode: string;
  pages: RawOcrTranscriptPage[];
}

const NON_DDU_DOC_CATEGORIES = new Set([
  'developer_payment_cert',
  'payment_proof',
  'rosreestr_extract',
  'egrn',
  'buyer_proof',
  'passport',
  'spouse_consent',
  'bank_statement',
  'mortgage_approval',
]);

function isDduContractOcrJob(job: any, vaultDoc?: any): boolean {
  const cat = String(job?.docCategory || vaultDoc?.docCategory || vaultDoc?.category || '').trim().toLowerCase();
  if (cat === 'ddu_contract') return true;
  if (cat && NON_DDU_DOC_CATEGORIES.has(cat)) return false;
  return job?.extractedFields?.detectedDocType === 'ddu_contract';
}

function formatRubOrNotSpecified(val: unknown): string {
  const num = Number(val);
  if (val === undefined || val === null || val === '' || !Number.isFinite(num) || num <= 0) {
    return 'Не указано';
  }
  return `${num.toLocaleString('ru-RU')} ₽`;
}

/**
 * Smart assembly of text context for DDU analysis, prioritizing risk pages (FinOps <= 24k chars).
 */
function assembleSmartContext(
  pages: RawOcrTranscriptPage[],
  lotMeta: any,
  riskFlags: any[],
  dduExtracted?: any,
  paymentCertExtracted?: any
): string {
  const selectedPages = new Set<number>();

  // Always include first 3 pages (parties, subject, price, escrow)
  for (const p of pages) {
    if (p.pageNumber <= 3) selectedPages.add(p.pageNumber);
  }

  // Include pages flagged by OCR risk scanner
  if (Array.isArray(riskFlags)) {
    for (const rf of riskFlags) {
      if (rf.pageNumber) selectedPages.add(rf.pageNumber);
    }
  }

  // Scan for key risk keywords on other pages
  const KEYWORD_REGEX = /(?:согласи[а-яё]*\s+застройщик[а-яё]*|комисси[а-яё]*\s+уступк[а-яё]*|штраф\s+за\s+расторжени[а-яё]*|материнск[а-яё]*|семейн[а-яё]*\s+капитал|ипотек[а-яё]*|залог|обременени[а-яё]*|эскроу|неустойк[а-яё]*)/iu;
  for (const p of pages) {
    if (KEYWORD_REGEX.test(p.fullText)) {
      selectedPages.add(p.pageNumber);
    }
  }

  // Build text chunks in page order
  const chunks: string[] = [];
  const sortedPageNumbers = Array.from(selectedPages).sort((a, b) => a - b);

  let currentLength = 0;
  const MAX_CHAR_LIMIT = 22000;

  for (const pageNum of sortedPageNumbers) {
    const pageObj = pages.find((p) => p.pageNumber === pageNum);
    if (!pageObj) continue;

    const pageHeader = `\n\n--- СТРАНИЦА ${pageNum} ---\n`;
    const textToAdd = pageHeader + pageObj.fullText.trim();

    if (currentLength + textToAdd.length > MAX_CHAR_LIMIT) {
      const remaining = MAX_CHAR_LIMIT - currentLength;
      if (remaining > 200) {
        chunks.push(textToAdd.slice(0, remaining) + '\n[Обрезано по лимиту контекста]');
      }
      break;
    }

    chunks.push(textToAdd);
    currentLength += textToAdd.length;
  }

  const dduPriceRub = lotMeta?.dduContractPrice ?? lotMeta?.originalPurchasePriceRub ?? lotMeta?.priceRub;
  const paidRub = lotMeta?.cashPaidBySeller ?? lotMeta?.paidAmountRub;
  const remainingDebtRub =
    lotMeta?.remainingInstallmentDebt ??
    (dduPriceRub !== undefined && paidRub !== undefined
      ? Math.max(0, Number(dduPriceRub) - Number(paidRub))
      : undefined);
  const areaVal = lotMeta?.areaM2 ?? lotMeta?.areaSqm ?? lotMeta?.area;

  const lotSummaryHeader = `СВЕДЕНИЯ ПО ОБЪЕКТУ И ОПЛАТЕ ИЗ БАЗЫ И OCR:
- Код лота: #${lotMeta?.lotCode || 'Не указано'}
- Общая цена ДДУ (из карточки лота): ${formatRubOrNotSpecified(dduPriceRub)}
- Фактически оплачено продавцом (из карточки лота): ${paidRub !== undefined && paidRub !== null && Number.isFinite(Number(paidRub)) ? Number(paidRub).toLocaleString('ru-RU') + ' ₽' : 'Не указано'}
- Остаток неоплаченного долга / рассрочки (из карточки лота): ${remainingDebtRub !== undefined && Number.isFinite(Number(remainingDebtRub)) ? Number(remainingDebtRub).toLocaleString('ru-RU') + ' ₽' : 'Не указано'}
- Проектная площадь (из карточки лота): ${areaVal || 'Не указано'} кв.м
- Трек сделки: ${lotMeta?.dealTrack || 'primary_ddu'}
- Цена ДДУ (извлечено OCR из ДДУ): ${formatRubOrNotSpecified(dduExtracted?.fullPriceRub)}
- Оплачено по ДДУ (извлечено OCR из ДДУ): ${dduExtracted?.paidAmountRub !== undefined ? formatRubOrNotSpecified(dduExtracted?.paidAmountRub) : 'Не указано'}
- Справка об оплате от застройщика (OCR): ${paymentCertExtracted ? `оплачено ${formatRubOrNotSpecified(paymentCertExtracted.paidAmountRub)}, цена договора ${formatRubOrNotSpecified(paymentCertExtracted.fullPriceRub)}` : 'Не указано / не загружена'}
`;

  return `${lotSummaryHeader}\nИЗВЛЕЧЕННЫЙ ТЕКСТ ДОГОВОРА УЧАСТИЯ В ДОЛЕВОМ СТРОИТЕЛЬСТВЕ (ДДУ):${chunks.join('')}`;
}

const SYSTEM_PROMPT = `Ты — ведущий юрист по недвижимости РФ и эксперт по банкротному праву (214-ФЗ, 127-ФЗ «О несостоятельности», ст. 302 ГК РФ).
Твоя задача — провести строгий, исключительно фактологический предварительный правовой аудит договора участия в долевом строительстве (ДДУ) для закрытой инвестиционной платформы DomExit.

ПРАВИЛА И СТРОГИЕ ОГРАНИЧЕНИЯ:
1. СТРОГИЙ ЗАПРЕТ НА ВЫДУМЫВАНИЕ СУДЕБНОЙ ПРАКТИКИ И ЦИТАТ:
   - КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО выдумывать, домысливать или ссылаться на конкретные судебные прецеденты, постановления пленумов, определения ВС РФ, номера дел или статьи, не подтверждённые текстом (включая любые выдуманные ссылки на ВАС РФ № 63 и т.п.).
   - В поле "quote" указывай ТОЛЬКО дословную короткую цитату из переданного текста ДДУ. Если подходящей цитаты нет — не добавляй выдуманный пункт.
2. СТРОГИЙ УЧЁТ ОПЛАТЫ (ФАКТИЧЕСКИ ОПЛАЧЕНО vs ОБЩАЯ ЦЕНА ДДУ):
   - КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО предполагать или утверждать, что договор оплачен на 100%, если в предоставленном тексте и сводных данных нет прямого документального подтверждения полной оплаты всей цены ДДУ.
   - Всегда сравнивай фактически оплаченную сумму (paidAmount) с общей ценой договора (total DDU price) и явно отражай остаток долга / рассрочки в "contractSummaryRu" и в оси "developer_settlement".
   - Если оплата неполная или справка об оплате отсутствует/не подтверждает 100% оплату, статус "developer_settlement" НЕ может быть "verified_safe" — ставь "needs_attention" или "high_risk".
3. ПРОТИВОРЕЧИВЫЕ ИЛИ ОТСУТСТВУЮЩИЕ ДАННЫЕ:
   - Если какие-либо данные отсутствуют в тексте ДДУ или противоречат друг другу (например, разные суммы цены, оплаты или площади в карточке лота и в тексте ДДУ), НЕ угадывай и НЕ сглаживай противоречие — прямо пиши "Не указано" (и зафиксируй расхождение в замечании), а для числовых полей "developerPenaltyPct" и "developerConsentFeeRub" возвращай null, если точное значение не указано в тексте.
4. Выдели существенные условия и рисковые пункты из текста ДДУ:
   - Требуется ли согласие застройщика на уступку прав требований (цессию)? Есть ли плата/комиссия за согласие?
   - Штрафы или неустойки за расторжение договора дольщиком (developerPenaltyPct).
   - Риск использования материнского (семейного) капитала (maternalCapitalRisk: "none" | "suspected" | "confirmed"). Если упомянут — "confirmed", если есть сомнения в источниках оплаты — "suspected".
   - Ипотечные обременения или залог прав (encumbranceRisk: "none" | "mortgage" | "arrest" | "other").
5. СТРОГОЕ ПРАВИЛО ДЛЯ 5 ОСЕЙ ПРОВЕРКИ (suggestedAxes):
   - title_encumbrances (Титул и обременения)
   - bankruptcy_debts (Банкротство и задолженности): ЗАПРЕЩЕНО указывать "verified_safe", так как договор не доказывает отсутствие банкротства! Всегда указывай "needs_attention" с пояснением «По договору рисков не выявлено, требуется обязательная проверка продавца по базам ЕФРСБ, ФССП и КАД Арбитр».
   - developer_settlement (Расчеты с застройщиком и эскроу): проверяй фактическую сумму оплаты против цены ДДУ, наличие справки об оплате и условия эскроу-счета.
   - family_matkap (Семейный статус и маткапитал): проверяй привлечение маткапитала и необходимость согласия супруга.
   - cession_escrow (Уступка прав и перевод долга): отражай требования согласия застройщика.
6. МЕМОРАНДУМ 61.2 ФЗ-127 (draftProtectionMemo612Ru):
   Сформируй краткий фактологический чек-лист добросовестности будущего приобретателя (ст. 302 ГК РФ, ст. 61.2 ФЗ-127, 214-ФЗ) строго на основе переданных данных: укажи реальный статус оплаты (без домысливания 100% оплаты), необходимость проверки рыночности цены, отсутствия аффилированности и проведения безналичных расчетов. Без выдуманных судебных дел.
7. Выведи ответ СТРОГО в формате JSON по следующей схеме:
{
  "contractSummaryRu": "Краткое резюме договора (стороны, объект, цена ДДУ, фактически оплаченная сумма / остаток или 'Не указано', сроки сдачи)",
  "developerPenaltyPct": 10,
  "developerConsentFeeRub": 0,
  "developerConsentRequired": true,
  "maternalCapitalRisk": "none",
  "encumbranceRisk": "mortgage",
  "keyClauses": [
    {
      "topic": "developer_consent",
      "pageNumber": 5,
      "quote": "дословная короткая цитата из договора",
      "riskLevel": "medium",
      "explanationRu": "пояснение для юриста"
    }
  ],
  "suggestedAxes": [
    {
      "axisId": "title_encumbrances",
      "suggestedStatus": "needs_attention",
      "draftNoteRu": "Текст предварительного замечания",
      "pageRefs": [1, 2],
      "confidence": 85
    }
  ],
  "draftProtectionMemo612Ru": "Юридический проект чек-листа добросовестности строго по фактам...",
  "missingDocsRecommendationRu": [
    "Справка от застройщика о полной оплате цены договора",
    "Справка из банка об остатке задолженности по ипотеке"
  ]
}`;

export async function analyzeLotFromOcr(params: {
  lotCode: string;
  ocrJobId?: string;
  requestedBy: string;
  forceReanalyze?: boolean;
  overrideIamToken?: string;
}): Promise<AiLegalAnalysisRecord> {
  const lotCode = params.lotCode.trim().toUpperCase();
  const ydb = getYdbClient();
  const s3 = getS3Client();
  const cfg = getConfig();
  const privateBucket = cfg.S3_PRIVATE_BUCKET;

  logger.info('[DduLegalCopilot] Starting contract legal audit request', {
    meta: { lotCode, ocrJobId: params.ocrJobId, force: params.forceReanalyze },
  });

  // 1. Resolve Target OCR Job for ddu_contract FIRST (never pick a payment cert or non-DDU job)
  const lotJobs = await getOcrJobsForLot(lotCode);
  const completedJobs = lotJobs.filter((j) => j.status === 'completed' && Boolean(j.rawTextS3Key));
  const paymentCertJob = completedJobs.find((j) => {
    const cat = String(j.docCategory || '').trim().toLowerCase();
    return cat === 'developer_payment_cert' || cat === 'payment_proof';
  });

  let ocrJob: any = null;
  if (params.ocrJobId) {
    const requestedJob = await ydb.getItem<any>('ai_ocr_jobs', params.ocrJobId);
    if (requestedJob && requestedJob.status === 'completed' && requestedJob.rawTextS3Key) {
      const vaultDoc = requestedJob.documentId
        ? await ydb.getItem<any>('documents_vault', requestedJob.documentId).catch(() => null)
        : null;
      if (isDduContractOcrJob(requestedJob, vaultDoc)) {
        ocrJob = requestedJob;
      } else {
        logger.warn('[DduLegalCopilot] Requested ocrJobId is not ddu_contract; falling back to lot DDU job', {
          meta: { lotCode, requestedOcrJobId: params.ocrJobId, docCategory: requestedJob.docCategory },
        });
      }
    }
  }

  if (!ocrJob) {
    ocrJob = completedJobs.find(
      (j) => String(j.docCategory || '').trim().toLowerCase() === 'ddu_contract'
    );
  }

  if (!ocrJob) {
    for (const candidate of completedJobs) {
      const cat = String(candidate.docCategory || '').trim().toLowerCase();
      if (cat && NON_DDU_DOC_CATEGORIES.has(cat)) continue;
      const vaultDoc = candidate.documentId
        ? await ydb.getItem<any>('documents_vault', candidate.documentId).catch(() => null)
        : null;
      if (isDduContractOcrJob(candidate, vaultDoc)) {
        ocrJob = candidate;
        break;
      }
    }
  }

  if (!ocrJob || ocrJob.status !== 'completed') {
    throw new Error(
      `Сначала загрузите договор ДДУ (категория ddu_contract) и запустите Vision OCR именно для договора ДДУ лота #${lotCode}.`
    );
  }

  if (!ocrJob.rawTextS3Key) {
    throw new Error(`В задаче OCR #${ocrJob.id} отсутствует ключ распознанного текста в S3.`);
  }

  // 2. Check Idempotency Cache in ai_legal_analyses_v2 against the resolved DDU ocrJob.id
  if (!params.forceReanalyze) {
    try {
      const res = await ydb.queryByIndex<AiLegalAnalysisRecord>({
        tableName: 'ai_legal_analyses',
        indexName: 'ocrJobId-index',
        hashKey: 'ocrJobId',
        hashValue: ocrJob.id,
      });
      const cached = res?.items?.[0];
      if (cached && cached.status === 'completed') {
        logger.info('[DduLegalCopilot] Returning cached analysis for DDU ocrJobId', {
          meta: { id: cached.id, ocrJobId: ocrJob.id },
        });
        return { ...cached, isCached: true };
      }
    } catch (cacheErr: any) {
      logger.warn('[DduLegalCopilot] Cache lookup failed, proceeding to fresh analysis', {
        meta: { error: cacheErr.message },
      });
    }
  }

  // 3. Download Full Transcript from S3
  logger.info('[DduLegalCopilot] Fetching OCR transcript from S3', { meta: { s3Key: ocrJob.rawTextS3Key } });
  const s3Res = await s3.send(
    new GetObjectCommand({
      Bucket: privateBucket,
      Key: ocrJob.rawTextS3Key,
    })
  );

  const rawJsonStr = await s3Res.Body?.transformToString('utf-8');
  if (!rawJsonStr) {
    throw new Error('Пустой файл расшифровки OCR в хранилище S3.');
  }

  const transcript: RawOcrTranscript = JSON.parse(rawJsonStr);
  const pages = transcript.pages || [];
  if (pages.length === 0) {
    throw new Error('В файле расшифровки OCR отсутствуют страницы текста.');
  }

  // Fetch lot details from database
  let lotMeta: any = null;
  try {
    lotMeta = await ydb.getItem('lots', lotCode);
  } catch {
    // non-fatal
  }

  // 4. Assemble Smart Truncated Context
  const smartContext = assembleSmartContext(
    pages,
    lotMeta || { lotCode },
    ocrJob.extractedFields?.riskFlags || [],
    ocrJob.extractedFields,
    paymentCertJob?.extractedFields
  );

  // 5. Invoke YandexGPT Pro (Tier: pro, temperature: 0.1, maxTokens: 2200)
  logger.info('[DduLegalCopilot] Invoking YandexGPT Pro for legal extraction', {
    meta: { contextLength: smartContext.length },
  });

  const completionResult = await completeJson<any>({
    tier: 'pro',
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: smartContext,
    temperature: 0.1,
    maxTokens: 2200,
    overrideIamToken: params.overrideIamToken,
  });

  const gptData = completionResult.data;

  // 6. Ensure Strict Rules:
  //    - bankruptcy_debts MUST NOT be verified_safe
  //    - developer_settlement MUST NOT be verified_safe when unpaid balance exists or payment cert is absent
  const lotDduPrice = lotMeta?.dduContractPrice ?? lotMeta?.originalPurchasePriceRub ?? lotMeta?.priceRub;
  const lotPaid = lotMeta?.cashPaidBySeller ?? lotMeta?.paidAmountRub;
  const lotRemainingDebt =
    lotMeta?.remainingInstallmentDebt ??
    (lotDduPrice !== undefined && lotPaid !== undefined ? Math.max(0, Number(lotDduPrice) - Number(lotPaid)) : undefined);
  const hasUnpaidBalance =
    (lotDduPrice !== undefined && lotPaid !== undefined && Number(lotPaid) < Number(lotDduPrice)) ||
    (lotRemainingDebt !== undefined && Number(lotRemainingDebt) > 0);

  const normalizedAxes: SuggestedAxisItem[] = (gptData.suggestedAxes || []).map((ax: any) => {
    if (ax.axisId === 'bankruptcy_debts' && ax.suggestedStatus === 'verified_safe') {
      return {
        ...ax,
        suggestedStatus: 'needs_attention',
        draftNoteRu:
          ax.draftNoteRu ||
          'По тексту ДДУ обременений не выявлено. Требуется обязательная проверка продавца по базам ЕФРСБ, ФССП и КАД Арбитр.',
      };
    }
    if (ax.axisId === 'developer_settlement' && ax.suggestedStatus === 'verified_safe' && (hasUnpaidBalance || !paymentCertJob)) {
      const suffix = hasUnpaidBalance
        ? ' Выявлена неполная оплата цены ДДУ / остаток задолженности.'
        : ' Отсутствует OCR-подтверждённая справка застройщика о полной оплате.';
      return {
        ...ax,
        suggestedStatus: 'needs_attention',
        draftNoteRu: ax.draftNoteRu ? `${ax.draftNoteRu}${suffix}` : suffix.trim(),
      };
    }
    return ax;
  });

  // 7. Save to ai_legal_analyses_v2
  const analysisId = `lga-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const nowIso = new Date().toISOString();

  const record: AiLegalAnalysisRecord = {
    id: analysisId,
    lotCode,
    ocrJobId: ocrJob.id,
    modelUri: completionResult.modelUri,
    status: 'completed',
    inputTokens: completionResult.usage.inputTextTokens,
    outputTokens: completionResult.usage.completionTokens,
    estimatedCostRub: completionResult.usage.estimatedCostRub,
    contractSummaryRu: gptData.contractSummaryRu || 'Анализ договора ДДУ завершён.',
    developerPenaltyPct:
      typeof gptData.developerPenaltyPct === 'number' ? gptData.developerPenaltyPct : undefined,
    developerConsentFeeRub:
      typeof gptData.developerConsentFeeRub === 'number' ? gptData.developerConsentFeeRub : undefined,
    developerConsentRequired: Boolean(gptData.developerConsentRequired),
    maternalCapitalRisk: gptData.maternalCapitalRisk || 'none',
    encumbranceRisk: gptData.encumbranceRisk || 'none',
    keyClauses: Array.isArray(gptData.keyClauses) ? gptData.keyClauses : [],
    suggestedAxes: normalizedAxes,
    draftProtectionMemo612Ru: gptData.draftProtectionMemo612Ru || '',
    missingDocsRecommendationRu: Array.isArray(gptData.missingDocsRecommendationRu)
      ? gptData.missingDocsRecommendationRu
      : [],
    createdBy: params.requestedBy,
    createdAt: nowIso,
  };

  await ydb.putItem('ai_legal_analyses', record);

  // 8. Log Audit Event
  try {
    await ydb.putItem('audit_logs', {
      id: `audit-copilot-${Date.now()}`,
      action: 'AI_LEGAL_COPILOT_ANALYZED',
      lotCode,
      targetId: analysisId,
      actorId: params.requestedBy,
      timestamp: nowIso,
      details: JSON.stringify({
        ocrJobId: ocrJob.id,
        tokens: completionResult.usage.totalTokens,
        costRub: completionResult.usage.estimatedCostRub,
        maternalCapitalRisk: record.maternalCapitalRisk,
      }),
    });
  } catch (auditErr: any) {
    logger.warn('[DduLegalCopilot] Non-fatal: failed writing audit log', { meta: { error: auditErr.message } });
  }

  logger.info('[DduLegalCopilot] Analysis completed and persisted successfully', {
    meta: {
      analysisId,
      lotCode,
      tokens: completionResult.usage.totalTokens,
      costRub: completionResult.usage.estimatedCostRub,
    },
  });

  return record;
}

export async function getLegalAnalysesForLot(lotCode: string): Promise<AiLegalAnalysisRecord[]> {
  const code = lotCode.trim().toUpperCase();
  const ydb = getYdbClient();
  try {
    const list = await ydb.queryAllByIndex<AiLegalAnalysisRecord>({
      tableName: 'ai_legal_analyses',
      indexName: 'lotCode-createdAt-index',
      hashKey: 'lotCode',
      hashValue: code,
      limit: 20,
    });
    return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (err: any) {
    logger.error('[DduLegalCopilot] Failed fetching analyses for lot', { meta: { lotCode, error: err.message } });
    return [];
  }
}
