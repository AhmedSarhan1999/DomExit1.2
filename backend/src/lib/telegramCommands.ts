import { telegramClient, escapeHtml } from './telegramClient.js';
import {
  STAGE_LABELS,
  STAGE_TRANSITIONS,
  relayBridgedMessage,
  findTelegramBindingByChat,
  buildStaffAliasSet,
  clearUserTelegramFields,
} from './telegramWorkflow.js';
import { handleTelegramCallback } from './telegramCallbacks.js';
import { computeMatchScore, rankApplications } from './buyBoxEngine.js';
import { logger } from './logger.js';
import {
  getAiLabConfig,
  canUseAiFeature,
} from '../modules/proptech-ai/aiFeatureFlags.js';
import {
  handleConciergeMessage,
} from '../modules/proptech-ai/ragConciergeService.js';
import { isPubliclyVisibleLot, isCanaryLot } from './lotVisibility.js';

function collectDistinctActiveBuyBoxes(allBuyBoxes: any[]): any[] {
  const dedupedByUser = new Map<string, any>();
  for (const bb of allBuyBoxes || []) {
    if (!bb) continue;
    const rawUid = String(bb.userId || '').trim() || String(bb.id || '').replace(/^bb:/i, '').trim();
    if (!rawUid) continue;
    const prev = dedupedByUser.get(rawUid);
    const isCanonical = bb.id === `bb:${rawUid}`;
    const currTs = new Date(bb.updatedAt || bb.createdAt || 0).getTime();
    const prevTs = prev ? new Date(prev.updatedAt || prev.createdAt || 0).getTime() : -1;
    if (!prev || isCanonical || currTs >= prevTs) {
      dedupedByUser.set(rawUid, { ...bb, userId: rawUid });
    }
  }
  return Array.from(dedupedByUser.values()).filter((b: any) => b.active !== false);
}

export async function showMainMenu(
  chatId: string | number,
  binding: any,
  cfg: any,
  greetingPrefix?: string
): Promise<void> {
  if (!binding) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: [
        `🔒 <b>Требуется привязка аккаунта</b>`,
        ``,
        `Для доступа к меню и управлению сделками привяжите ваш аккаунт DomExit:`,
        `1. Перейдите на сайт ${cfg.PUBLIC_BASE_URL}`,
        `2. В личном кабинете нажмите кнопку <b>«Подключить Telegram»</b>.`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Перейти на сайт DomExit', url: cfg.PUBLIC_BASE_URL }]],
      },
    });
    return;
  }

  const role = binding.role;
  const menuHeader = `📋 <b>Главное меню [${role === 'owner' ? 'Владелец' : role === 'employee' ? 'Куратор' : 'Клиент'}]</b>`;
  const menuText = greetingPrefix ? `${greetingPrefix}\n\n${menuHeader}` : menuHeader;
  const buttons: any[] = [];

  if (role === 'owner') {
    buttons.push([
      { text: '📊 Сводка /stats', callback_data: 'cmd_stats' },
      { text: '📈 Радар /demand', callback_data: 'cmd_demand' },
    ]);
    buttons.push([
      { text: '📋 Задачи /tasks', callback_data: 'cmd_tasks' },
      { text: '👥 Команда /team', callback_data: 'cmd_team' },
    ]);
    buttons.push([
      { text: '🌐 Админка', url: `${cfg.PUBLIC_BASE_URL}/admin/dashboard` },
      { text: '🌐 Открыть сайт', url: cfg.PUBLIC_BASE_URL },
    ]);
  } else if (role === 'employee') {
    buttons.push([
      { text: '📋 Мои задачи', callback_data: 'cmd_mytasks' },
      { text: '🌐 Админка', url: `${cfg.PUBLIC_BASE_URL}/admin/dashboard` },
    ]);
  } else {
    buttons.push([
      { text: '📑 Мои объекты', callback_data: 'cmd_mydeals' },
      { text: '🎯 Buy-Box /matches', callback_data: 'cmd_matches' },
    ]);
    buttons.push([
      { text: '🌐 Личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` },
    ]);
  }

  try {
    const config = await getAiLabConfig();
    if (canUseAiFeature(config, 'aiConciergeRag', role)) {
      buttons.push([{ text: '🤖 AI-Консьерж /ai', callback_data: 'cmd_ai_concierge' }]);
    }
  } catch {
    // non-fatal
  }

  await telegramClient.sendMessage({
    chat_id: chatId,
    text: menuText,
    reply_markup: { inline_keyboard: buttons },
  });
}

export async function showStats(chatId: string | number, binding: any, ydb: any, cfg: any): Promise<void> {
  if (!binding) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `🔒 Для просмотра сводки привяжите аккаунт на сайте:\n${cfg.PUBLIC_BASE_URL}`,
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Открыть сайт', url: cfg.PUBLIC_BASE_URL }]],
      },
    });
    return;
  }

  if (binding.role !== 'owner' && binding.role !== 'employee') {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '⛔ Оперативная сводка доступна только для руководства и сотрудников платформы.',
    });
    return;
  }

  const [rawLots, rawDeals, allBuyBoxes] = await Promise.all([
    ydb.scanAll('lots', 500),
    ydb.scanAll('deals', 500),
    ydb.scanAll('buy_boxes', 500).catch(() => []),
  ]);

  const dedupedLotsMap = new Map<string, any>();
  for (const l of rawLots || []) {
    if (!l || isCanaryLot(l.lotCode) || isCanaryLot(l.code) || isCanaryLot(l.id)) continue;
    const key = String(l.lotCode || l.id || '').trim().toUpperCase();
    if (key) dedupedLotsMap.set(key, l);
  }
  const lots = Array.from(dedupedLotsMap.values());

  const dedupedDealsMap = new Map<string, any>();
  for (const d of rawDeals || []) {
    if (!d || isCanaryLot(d.lotCode)) continue;
    const key = String(d.dealId || d.id || '').trim();
    if (key) dedupedDealsMap.set(key, d);
  }
  const deals = Array.from(dedupedDealsMap.values());
  const activeBuyers = collectDistinctActiveBuyBoxes(allBuyBoxes || []);

  const INTAKE_AUDIT_PACKAGING_STATUSES = new Set([
    'draft',
    'intake_moderation',
    'pending_curator_assignment',
    'pending_legal_audit',
    'legal_audit',
    'approved_for_packaging',
    'packaging',
    'pending_owner_approval',
    'approved_assigned',
  ]);
  let moderationCount = 0;
  let activeCount = 0;
  let inDealCount = 0;
  let closedLotsCount = 0;
  let rejectedLotsCount = 0;

  for (const l of lots) {
    const st = String(l.status || '').trim();
    if (!st || INTAKE_AUDIT_PACKAGING_STATUSES.has(st)) {
      moderationCount++;
    } else if (st === 'available' || st === 'active') {
      activeCount++;
    } else if (st === 'in_deal' || st === 'reserved' || st === 'deal_closing') {
      inDealCount++;
    } else if (st === 'closed' || st === 'sold' || st === 'completed') {
      closedLotsCount++;
    } else {
      rejectedLotsCount++;
    }
  }

  const TERMINAL_DEAL_STAGES = new Set(['completed', 'closed', 'cancelled', 'failed_audit']);
  const TERMINAL_DEAL_STATUSES = new Set(['closed', 'cancelled', 'failed_audit', 'completed']);
  const activeDealsCount = deals.filter(
    (d: any) =>
      !TERMINAL_DEAL_STAGES.has(String(d.stage || '')) &&
      !TERMINAL_DEAL_STATUSES.has(String(d.status || ''))
  ).length;
  const closedDealsCount = deals.filter(
    (d: any) =>
      ['completed', 'closed'].includes(String(d.stage || '')) ||
      ['closed', 'completed'].includes(String(d.status || ''))
  ).length;

  const statsMsg = [
    `📊 <b>Оперативная сводка платформы DomExit</b>`,
    ``,
    `Всего объектов: <b>${lots.length}</b>`,
    `• На модерации / приеме / упаковке: <b>${moderationCount}</b>`,
    `• Активны в каталоге: <b>${activeCount}</b>`,
    `• В процессе сделки / бронь: <b>${inDealCount}</b>`,
    `• Успешно закрыто / продано: <b>${closedLotsCount}</b>`,
    `• Отклонено / отменено / архив: <b>${rejectedLotsCount}</b>`,
    ``,
    `Активных сделок в работе: <b>${activeDealsCount}</b>`,
    `Закрытых / завершённых сделок: <b>${closedDealsCount}</b>`,
    `Активных инвесторов (Buy-Box): <b>${activeBuyers.length}</b>`,
  ].join('\n');

  await telegramClient.sendMessage({
    chat_id: chatId,
    text: statsMsg,
    reply_markup: {
      inline_keyboard: [
        [
          { text: '📋 Задачи /tasks', callback_data: 'cmd_tasks' },
          { text: '🌐 Админка', url: `${cfg.PUBLIC_BASE_URL}/admin/dashboard` },
        ],
      ],
    },
  });
}

export async function showTasks(chatId: string | number, binding: any, ydb: any, cmd: string, cfg: any): Promise<void> {
  if (!binding) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `🔒 Для просмотра задач привяжите аккаунт на сайте:\n${cfg.PUBLIC_BASE_URL}`,
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Открыть сайт', url: cfg.PUBLIC_BASE_URL }]],
      },
    });
    return;
  }

  if (binding.role !== 'owner' && binding.role !== 'employee') {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '⛔ Задачи доступны только для сотрудников и кураторов платформы.',
    });
    return;
  }

  const [lots, deals] = await Promise.all([
    ydb.scanAll('lots', 500),
    ydb.scanAll('deals', 500),
  ]);
  const isOwner = binding.role === 'owner';
  const staffAliases = buildStaffAliasSet({
    id: binding.userId,
    assignedEmployeeId: binding.assignedEmployeeId,
  });

  const closedDealLotKeys = new Set<string>();
  for (const d of deals || []) {
    const dStage = String(d.stage || '').toLowerCase();
    const dStatus = String(d.status || '').toLowerCase();
    if (['completed', 'closed', 'sold'].includes(dStage) || ['completed', 'closed', 'sold'].includes(dStatus)) {
      if (d.lotCode) closedDealLotKeys.add(String(d.lotCode).trim().toUpperCase());
      if (d.lotId) closedDealLotKeys.add(String(d.lotId).trim().toUpperCase());
    }
  }

  const EXCLUDED_TASK_STATUSES = new Set([
    'closed',
    'completed',
    'sold',
    'rejected',
    'cancelled',
    'archived',
    'draft',
  ]);

  const dedupedByCode = new Map<string, any>();
  for (const l of lots || []) {
    const status = String(l.status || '').trim().toLowerCase();
    if (EXCLUDED_TASK_STATUSES.has(status)) continue;

    const codeKey = String(l.lotCode || l.id || '').trim().toUpperCase();
    const idKey = String(l.id || '').trim().toUpperCase();
    if (closedDealLotKeys.has(codeKey) || (idKey && closedDealLotKeys.has(idKey))) continue;

    if (isOwner && cmd === '/tasks') {
      if (!l.assignedEmployeeId && !l.complexName) continue;
    } else {
      const assignedCandidates = [
        l.assignedEmployeeId,
        l.assignedCuratorId,
        l.curatorEmployeeId,
        l.curatorId,
      ]
        .filter(Boolean)
        .map((v: any) => String(v).trim().toLowerCase());
      const matchesStaff = assignedCandidates.some((c: string) => staffAliases.has(c));
      if (!matchesStaff && !(isOwner && !l.assignedEmployeeId)) continue;
    }

    const prev = dedupedByCode.get(codeKey);
    const currTs = new Date(l.updatedAt || l.createdAt || 0).getTime();
    const prevTs = prev ? new Date(prev.updatedAt || prev.createdAt || 0).getTime() : -1;
    if (!prev || currTs >= prevTs) {
      dedupedByCode.set(codeKey, l);
    }
  }

  const pendingLots = Array.from(dedupedByCode.values())
    .sort((a: any, b: any) => {
      const ta = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const tb = new Date(b.updatedAt || b.createdAt || 0).getTime();
      return tb - ta;
    })
    .slice(0, 5);

  if (pendingLots.length === 0) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '🎉 Отличная работа! Все актуальные задачи и лоты распределены.',
    });
    return;
  }

  for (const lot of pendingLots) {
    const code = lot.lotCode || lot.id;
    const card = [
      `📌 <b>Лот #${escapeHtml(code)} [${escapeHtml(STAGE_LABELS[lot.status] || lot.status || 'intake')}]</b>`,
      `ЖК: <b>${escapeHtml(lot.complexName || 'Не указан')}</b>`,
      `Куратор: <b>${escapeHtml(lot.assignedEmployeeName || 'Не назначен')}</b>`,
    ].join('\n');

    await telegramClient.sendMessage({
      chat_id: chatId,
      text: card,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '⏭ Сменить этап', callback_data: `stage_menu:${code}` },
            { text: '💬 Ответить', callback_data: `reply:${code}:seller_curator` },
          ],
        ],
      },
    });
  }
}

export async function showTeam(chatId: string | number, binding: any, ydb: any, cfg: any): Promise<void> {
  if (!binding) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `🔒 Для просмотра состава команды привяжите аккаунт на сайте:\n${cfg.PUBLIC_BASE_URL}`,
    });
    return;
  }

  if (binding.role !== 'owner') {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '⛔ Просмотр команды доступен только владельцу платформы.',
    });
    return;
  }

  const employees = await ydb.scanAll('employees', 100);
  const teamMsg = [
    `👥 <b>Команда кураторов DomExit:</b>`,
    ``,
    ...employees.map((emp: any) => {
      return `• <b>${escapeHtml(emp.name)}</b> (${escapeHtml(emp.role || 'Куратор')})\n  Тел: ${escapeHtml(emp.phone || '—')} | Нагрузка: ${emp.activeDealsCount || 0} сделок`;
    }),
  ].join('\n');

  await telegramClient.sendMessage({ chat_id: chatId, text: teamMsg });
}

export async function showMyDeals(chatId: string | number, binding: any, ydb: any, cfg: any): Promise<void> {
  if (!binding) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: [
        `🔒 <b>Требуется привязка аккаунта</b>`,
        ``,
        `Для просмотра ваших сделок привяжите Telegram на сайте:`,
        `1. Перейдите в личный кабинет: ${cfg.PUBLIC_BASE_URL}/portal`,
        `2. Нажмите кнопку <b>«Подключить Telegram»</b>.`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Открыть личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` }]],
      },
    });
    return;
  }

  const deals = await ydb.scanAll('deals', 200);
  const myDeals = deals.filter(
    (d: any) => d.buyerId === binding.userId || d.sellerId === binding.userId || d.userId === binding.userId
  );

  if (myDeals.length === 0) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: 'У вас пока нет активных сделок на платформе DomExit.',
      reply_markup: {
        inline_keyboard: [
          [{ text: '🌐 Каталог объектов', url: `${cfg.PUBLIC_BASE_URL}/opportunities` }],
          [{ text: '🌐 Личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` }],
        ],
      },
    });
    return;
  }

  const list = myDeals
    .slice(0, 5)
    .map(
      (d: any) =>
        `• <b>Сделка #${escapeHtml(d.id || d.dealId)}</b>\n  Этап: ${escapeHtml(STAGE_LABELS[d.status] || d.status || 'В работе')}`
    )
    .join('\n\n');

  await telegramClient.sendMessage({
    chat_id: chatId,
    text: `📑 <b>Ваши сделки на платформе DomExit:</b>\n\n${list}`,
    reply_markup: {
      inline_keyboard: [
        [{ text: '🌐 Открыть кабинет сделки', url: `${cfg.PUBLIC_BASE_URL}/portal` }],
      ],
    },
  });
}

function formatRub(val: number | string | undefined): string {
  return Number(val || 0).toLocaleString('ru-RU');
}

function formatWave(wave?: string): string {
  switch (wave) {
    case 'gold_wave':
      return '🥇 Gold (24ч)';
    case 'silver_wave':
      return '🥈 Silver (открытая)';
    case 'capped_closed':
      return '🛑 Закрыт (квота)';
    case 'expired_closed':
      return '⌛ Закрыт (время)';
    default:
      return '🟢 Доступен';
  }
}

export async function showMatches(
  chatId: string | number,
  binding: any,
  ydb: any,
  cfg: any
): Promise<void> {
  if (!binding) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `🔒 Для подбора объектов по Buy-Box привяжите аккаунт на сайте:\n${cfg.PUBLIC_BASE_URL}`,
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Открыть сайт DomExit', url: cfg.PUBLIC_BASE_URL }]],
      },
    });
    return;
  }

  const buyBox = await ydb.getItem('buy_boxes', `bb:${binding.userId}`);
  if (!buyBox || buyBox.active === false) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: [
        `🎯 <b>Buy-Box не настроен или выключен</b>`,
        ``,
        `Для автоматического подбора лотов настройте параметры в личном кабинете:`,
        `• Бюджет и желаемый дисконт`,
        `• Локации и жилые комплексы`,
        `• Способ оплаты и готовность к быстрому выходу`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [[{ text: '⚙️ Настроить Buy-Box', url: `${cfg.PUBLIC_BASE_URL}/portal` }]],
      },
    });
    return;
  }

  const allLots = await ydb.scanAll('lots', 500);
  const activeLots = (allLots || []).filter((l: any) => {
    if (!isPubliclyVisibleLot(l) || l.isApproved === false) return false;
    if (Number(l.dduContractPrice || l.cashPaidBySeller || 0) <= 0) return false;
    if (
      l.dropConfig?.waveStatus === 'expired_closed' ||
      l.dropConfig?.waveStatus === 'capped_closed' ||
      l.dropConfig?.waveStatus === 'in_deal' ||
      l.dropConfig?.waveStatus === 'closed'
    ) {
      return false;
    }
    return true;
  });

  const scoredLots: Array<{ lot: any; score: number; eligible: boolean }> = [];
  for (const lot of activeLots) {
    const matchRes = computeMatchScore(lot, buyBox);
    if (matchRes.score >= 50) {
      scoredLots.push({ lot, score: matchRes.score, eligible: matchRes.eligibleForDrop });
    }
  }

  scoredLots.sort((a, b) => b.score - a.score);
  const topMatches = scoredLots.slice(0, 5);

  if (topMatches.length === 0) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: [
        `🔍 <b>Подходящих предложений пока нет</b>`,
        ``,
        `По вашему Buy-Box (бюджет: до <b>${formatRub(buyBox.maxBudgetRub)} ₽</b>, дисконт от <b>${buyBox.minDiscountPercent}%</b>) на текущий момент нет активных совпадений.`,
        ``,
        `Как только появится объект с дисконтом, бот моментально пришлет уведомление!`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [{ text: '📋 Главное меню', callback_data: 'menu' }],
          [{ text: '🌐 Каталог на сайте', url: `${cfg.PUBLIC_BASE_URL}/catalog` }],
        ],
      },
    });
    return;
  }

  const tierBadge = buyBox.tier === 'gold' ? '🥇 GOLD' : buyBox.tier === 'bronze' ? '🥉 BRONZE' : '🥈 SILVER';
  const lines: string[] = [
    `🎯 <b>ТОП-5 СОВПАДЕНИЙ ПО ВАШЕМУ BUY-BOX [${tierBadge}]</b>`,
    `Бюджет: <b>до ${formatRub(buyBox.maxBudgetRub)} ₽</b> | Дисконт: <b>от ${buyBox.minDiscountPercent}%</b>`,
    ``,
  ];

  const buttons: any[] = [];
  for (let i = 0; i < topMatches.length; i++) {
    const { lot, score } = topMatches[i];
    const lotPrice = formatRub(lot.priceRub || lot.price);
    const disc = lot.discountPercent || (lot.marketPriceRub ? Math.round(((lot.marketPriceRub - (lot.priceRub || lot.price)) / lot.marketPriceRub) * 100) : 0);
    const wave = formatWave(lot.dropConfig?.waveStatus);
    const cap = lot.dropConfig?.maxApplicationsCap;
    const current = lot.dropConfig?.currentValidApplications || 0;
    const remainingSeats = cap ? Math.max(0, cap - current) : null;

    lines.push(
      `<b>#${i + 1} Лот #${escapeHtml(lot.lotCode || lot.id)}</b> — ЖК «${escapeHtml(lot.complexName || 'Не указан')}»`,
      `• Совпадение: <b>${score}%</b> | Дисконт: <b>${disc}%</b>`,
      `• Цена: <b>${lotPrice} ₽</b> | Волна: <b>${wave}</b>`,
      remainingSeats !== null ? `• Свободных мест в очереди: <b>${remainingSeats}</b>` : '',
      ``
    );

    buttons.push([
      {
        text: `⚡ Подать заявку #${escapeHtml(lot.lotCode || lot.id)} (${score}%)`,
        callback_data: `bb_app:${lot.lotCode || lot.id}`,
      },
    ]);
  }

  buttons.push([{ text: '📋 Главное меню', callback_data: 'menu' }]);

  await telegramClient.sendMessage({
    chat_id: chatId,
    text: lines.filter(Boolean).join('\n'),
    reply_markup: { inline_keyboard: buttons },
  });
}

export async function showQueue(
  chatId: string | number,
  binding: any,
  ydb: any,
  lotCodeInput: string,
  cfg: any
): Promise<void> {
  if (!binding || (binding.role !== 'owner' && binding.role !== 'employee')) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '⛔ Просмотр очереди заявок доступен только сотрудникам платформы.',
    });
    return;
  }

  const lotCode = (lotCodeInput || '').trim();
  if (!lotCode) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: 'Использование команды: <code>/queue КОД_ЛОТА</code>\nНапример: <code>/queue SPB-001</code>',
    });
    return;
  }

  let lot = await ydb.getItem('lots', lotCode);
  if (!lot) {
    const allLots = await ydb.scanAll('lots', 500);
    lot = (allLots || []).find((l: any) => l.lotCode === lotCode || l.id === lotCode);
  }

  if (!lot) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `❌ Лот #${escapeHtml(lotCode)} не найден в базе данных.`,
    });
    return;
  }

  const allApps = await ydb.scanAll('buyer_applications', 300);
  const targetLotCode = lot.lotCode || lotCode;
  const lotApps = (allApps || []).filter(
    (a: any) => (a.lotCode === lotCode || a.lotCode === targetLotCode) && a.queueStatus !== 'withdrawn'
  );

  if (lotApps.length === 0) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `📋 <b>Очередь по лоту #${escapeHtml(targetLotCode)}</b>\n\nЗаявок от инвесторов пока нет.`,
    });
    return;
  }

  const allBuyBoxes = await ydb.scanAll('buy_boxes', 300);
  const bbMap = new Map<string, any>();
  for (const bb of allBuyBoxes || []) {
    bbMap.set(bb.userId, bb);
  }

  const enriched = lotApps.map((a: any) => {
    const bb = bbMap.get(a.userId);
    return {
      ...a,
      tier: bb?.tier || 'silver',
      reliabilityScore: bb?.reliabilityScore ?? 100,
      noShowCount: bb?.noShowCount ?? 0,
    };
  });

  const ranked = rankApplications(enriched);

  const lines: string[] = [
    `📋 <b>ГИБРИДНАЯ ОЧЕРЕДЬ: ЛОТ #${escapeHtml(targetLotCode)}</b>`,
    `ЖК: <b>${escapeHtml(lot.complexName || 'Не указан')}</b> | Всего заявок: <b>${ranked.length}</b>`,
    `Волна: <b>${formatWave(lot.dropConfig?.waveStatus)}</b>`,
    ``,
  ];

  for (const app of (ranked as any[]).slice(0, 5)) {
    const statusIcon = app.queueStatus === 'priority_1' ? '👑' : app.queueStatus?.startsWith('reserve') ? '🥈' : '🔹';
    const tierIcon = app.tier === 'gold' ? '🥇' : app.tier === 'bronze' ? '🥉' : '🥈';
    const name = escapeHtml(app.userName || app.userEmail || 'Покупатель');

    lines.push(
      `${statusIcon} <b>#${app.queuePosition || 1} ${name}</b> [${tierIcon} ${escapeHtml((app.tier || 'silver').toUpperCase())}]`,
      `• Closing Score: <b>${app.closingScore}/105</b> (Match: ${app.matchScore}%)`,
      `• Оплата: <b>${escapeHtml(app.paymentMethod || 'кэш 100%')}</b>`,
      `• Выход 24ч: ${app.readiness24h ? '✅' : '❌'} | Депозит 48ч: ${app.deposit48h ? '✅' : '❌'}`,
      app.viewingDeadlineAt ? `• Срок просмотра: <i>${escapeHtml(app.viewingDeadlineAt)}</i>` : '',
      app.depositDeadlineAt ? `• Срок депозита: <i>${escapeHtml(app.depositDeadlineAt)}</i>` : '',
      ``
    );
  }

  const buttons = [
    [
      { text: '👑 Выбрать №1 + Резерв', callback_data: `q_sel:${targetLotCode}` },
      { text: '⏭ Передать очередь №2', callback_data: `q_prom:${targetLotCode}` },
    ],
    [{ text: '📋 Главное меню', callback_data: 'menu' }],
  ];

  await telegramClient.sendMessage({
    chat_id: chatId,
    text: lines.filter(Boolean).join('\n'),
    reply_markup: { inline_keyboard: buttons },
  });
}

export async function showDemand(
  chatId: string | number,
  binding: any,
  ydb: any,
  cfg: any
): Promise<void> {
  if (!binding || binding.role !== 'owner') {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '⛔ Радар спроса доступен только владельцу платформы.',
    });
    return;
  }

  const allBuyBoxes = await ydb.scanAll('buy_boxes', 500);
  const activeBoxes = collectDistinctActiveBuyBoxes(allBuyBoxes || []);

  const normalizeCity = (raw: string): string => {
    const c = String(raw || '').trim().toLowerCase();
    if (!c) return '';
    if (c === 'spb' || c.includes('санкт-петербург') || c.includes('петербург') || c === 'спб') return 'spb';
    if (c === 'msk' || c.includes('москв') || c === 'мск') return 'msk';
    return c;
  };

  const spbUsers = new Set<string>();
  const mskUsers = new Set<string>();
  const otherCityUsers = new Set<string>();
  const goldUsers = new Set<string>();
  const silverUsers = new Set<string>();
  const bronzeUsers = new Set<string>();
  const dduUsers = new Set<string>();
  const secondaryUsers = new Set<string>();
  let totalBudget = 0;
  let totalDiscount = 0;

  for (const bb of activeBoxes) {
    const uid = String(bb.userId);
    const rawCities: string[] = Array.isArray(bb.cities) && bb.cities.length > 0
      ? bb.cities
      : bb.targetCity
      ? [bb.targetCity]
      : [];
    const normCities = new Set(rawCities.map(normalizeCity).filter(Boolean));
    if (normCities.has('spb')) {
      spbUsers.add(uid);
    } else if (normCities.has('msk')) {
      mskUsers.add(uid);
    } else {
      otherCityUsers.add(uid);
    }

    if (bb.tier === 'gold') goldUsers.add(uid);
    else if (bb.tier === 'bronze') bronzeUsers.add(uid);
    else silverUsers.add(uid);

    if (bb.dealTracks?.includes('ddu_cession')) dduUsers.add(uid);
    if (bb.dealTracks?.includes('secondary_dkp')) secondaryUsers.add(uid);

    totalBudget += Number(bb.maxBudgetRub || 0);
    totalDiscount += Number(bb.minDiscountPercent || 0);
  }

  const spb = spbUsers.size;
  const msk = mskUsers.size;
  const otherCities = otherCityUsers.size;
  const gold = goldUsers.size;
  const silver = silverUsers.size;
  const bronze = bronzeUsers.size;
  const ddu = dduUsers.size;
  const secondary = secondaryUsers.size;

  const avgBudget = activeBoxes.length > 0 ? Math.round(totalBudget / activeBoxes.length) : 0;
  const avgDiscount = activeBoxes.length > 0 ? (totalDiscount / activeBoxes.length).toFixed(1) : '0.0';

  const text = [
    `📊 <b>РАДАР СПРОСА И ЛИКВИДНОСТИ (BUY-BOX RADAR)</b>`,
    ``,
    `👥 Всего активных инвесторов: <b>${activeBoxes.length}</b>`,
    ``,
    `<b>🏙 По городам:</b>`,
    `• Санкт-Петербург: <b>${spb}</b>`,
    `• Москва: <b>${msk}</b>`,
    `• Другие регионы: <b>${otherCities}</b>`,
    ``,
    `<b>🏅 По уровням верификации:</b>`,
    `• 🥇 Gold (Кэш 100%, 24ч выход): <b>${gold}</b>`,
    `• 🥈 Silver (Одобренная ипотека): <b>${silver}</b>`,
    `• 🥉 Bronze (Без подтверждения): <b>${bronze}</b>`,
    ``,
    `<b>📑 По типам сделок:</b>`,
    `• ДДУ / Переуступка: <b>${ddu}</b>`,
    `• Вторичка / ДКП: <b>${secondary}</b>`,
    ``,
    `💰 Средний макс. бюджет: <b>${formatRub(avgBudget)} ₽</b>`,
    `📉 Средний ожидаемый дисконт: <b>${avgDiscount}%</b>`,
  ].join('\n');

  await telegramClient.sendMessage({
    chat_id: chatId,
    text,
    reply_markup: {
      inline_keyboard: [
        [{ text: '🔄 Обновить сводку', callback_data: 'cmd_demand' }],
        [{ text: '📋 Главное меню', callback_data: 'menu' }],
      ],
    },
  });
}

async function resolveLinkedUserForChat(
  chatId: string | number,
  binding: any,
  ydb: any
): Promise<{ user: any | null; effectiveBinding: any | null }> {
  let user: any = null;
  try {
    const matched = await ydb.findByField('users', 'telegramChatId', String(chatId));
    if (Array.isArray(matched) && matched.length > 0) {
      user = matched[0];
    }
  } catch {
    // fallback below
  }

  if (!user && binding?.userId) {
    try {
      user = await ydb.getItem('users', binding.userId);
    } catch {
      user = null;
    }
  }

  if (!user && !binding) {
    return { user: null, effectiveBinding: null };
  }

  const effectiveBinding = {
    ...(binding || {}),
    chatId: String(chatId),
    userId: user?.id || binding?.userId,
    userEmail: user?.email || binding?.userEmail || '',
    role: user?.role || binding?.role || 'client',
    assignedEmployeeId: user?.assignedEmployeeId || binding?.assignedEmployeeId,
  };

  return { user, effectiveBinding };
}

export async function showStageMenu(
  chatId: string | number,
  binding: any,
  ydb: any,
  lotCodeInput: string
): Promise<void> {
  if (!binding || (binding.role !== 'owner' && binding.role !== 'employee')) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '⛔ Управление этапами лотов доступно только сотрудникам и владельцу платформы.',
    });
    return;
  }

  const lotCode = (lotCodeInput || '').trim();
  if (!lotCode) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: 'Использование команды: <code>/stage КОД_ЛОТА</code>\nНапример: <code>/stage SPB-001</code>',
    });
    return;
  }

  let lot = await ydb.getItem('lots', lotCode).catch(() => null);
  if (!lot) {
    const allLots = await ydb.scanAll('lots', 500);
    lot = (allLots || []).find(
      (l: any) =>
        String(l.lotCode || '').trim().toUpperCase() === lotCode.toUpperCase() ||
        String(l.id || '').trim().toUpperCase() === lotCode.toUpperCase()
    );
  }

  if (!lot) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `❌ Лот #${escapeHtml(lotCode)} не найден в базе данных.`,
    });
    return;
  }

  const resolvedCode = lot.lotCode || lot.id || lotCode;
  const currentStage = lot.status || 'intake_moderation';
  const allowedNext = STAGE_TRANSITIONS[currentStage] || [];

  if (allowedNext.length === 0) {
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: `Лот #${escapeHtml(resolvedCode)} находится на финальном этапе: <b>${escapeHtml(STAGE_LABELS[currentStage] || currentStage)}</b>`,
    });
    return;
  }

  const buttons = allowedNext.map((st) => [
    {
      text: `➡️ ${STAGE_LABELS[st] || st}`,
      callback_data: `stage_set:${resolvedCode}:${st}`,
    },
  ]);
  buttons.push([{ text: '❌ Отмена', callback_data: 'cancel' }]);

  await telegramClient.sendMessage({
    chat_id: chatId,
    text: `Выберите новый этап для лота #${escapeHtml(resolvedCode)}:\nТекущий: <b>${escapeHtml(STAGE_LABELS[currentStage] || currentStage)}</b>`,
    reply_markup: { inline_keyboard: buttons },
  });
}

const recentStartLocks = new Map<string, number>();

export function maskTelegramEmail(email?: string): string {
  if (!email || typeof email !== 'string') return '***';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return '***';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const maskedLocal = `${local.charAt(0)}***`;
  const domainParts = domain.split('.');
  const maskedDomain =
    domainParts.length >= 2 && domainParts[0].length > 0
      ? `${domainParts[0].charAt(0)}***.${domainParts.slice(1).join('.')}`
      : `${domain.charAt(0) || '*'}***`;
  return `${maskedLocal}@${maskedDomain}`;
}

async function acquireStartDebounceLock(
  chatId: string | number,
  scopeKey: string,
  ydb: any,
  ttlMs: number
): Promise<boolean> {
  const now = Date.now();
  const lockKey = `tg_start_lock:${chatId}:${scopeKey}`;

  if (recentStartLocks.size > 500) {
    for (const [k, exp] of recentStartLocks.entries()) {
      if (exp <= now) recentStartLocks.delete(k);
    }
  }

  const localExp = recentStartLocks.get(lockKey) || 0;
  if (now < localExp) {
    return false;
  }
  recentStartLocks.set(lockKey, now + ttlMs);

  if (typeof ydb?.callApi === 'function') {
    try {
      await ydb.callApi('DynamoDB_20120810.PutItem', {
        TableName: ydb.resolveTableName('rate_limits'),
        Item: {
          id: { S: lockKey },
          scope: { S: 'tg_start_debounce' },
          expiresAt: { N: String(now + ttlMs) },
          createdAt: { S: new Date(now).toISOString() },
        },
        ConditionExpression: 'attribute_not_exists(id) OR expiresAt < :now',
        ExpressionAttributeValues: {
          ':now': { N: String(now) },
        },
      });
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      if (/ConditionalCheckFailed|condition/i.test(msg)) {
        return false;
      }
    }
  }

  return true;
}

export async function handleTelegramMessage(
  msg: any,
  binding: any,
  ydb: any,
  cfg: any
): Promise<void> {
  const chatId = msg.chat?.id;
  if (!chatId) return;

  const text = (msg.text || '').trim();

  // Command: /start or /start bind_<token>
  if (text.startsWith('/start')) {
    const bindMatch = text.match(/\/start\s+bind_([a-f0-9]{32,64})/i);
    const debounceKey = bindMatch ? `bind:${bindMatch[1]}` : 'plain';
    const debounceTtl = bindMatch ? 15_000 : 5_000;
    const lockAcquired = await acquireStartDebounceLock(chatId, debounceKey, ydb, debounceTtl);
    if (!lockAcquired) {
      logger.info('Duplicate /start suppressed by debounce lock', {
        meta: { chatId, debounceKey },
      });
      return;
    }

    if (bindMatch) {
      const token = bindMatch[1];
      const linkToken = await ydb.getItem('telegram_link_tokens', token);

      if (!linkToken) {
        await telegramClient.sendMessage({
          chat_id: chatId,
          text: '❌ Ссылка для привязки недействительна или срок ее действия истек.\n\nЗапросите новую ссылку в личном кабинете на сайте:',
          reply_markup: {
            inline_keyboard: [
              [{ text: '🌐 Открыть личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` }],
            ],
          },
        });
        return;
      }

      if (linkToken.used) {
        await telegramClient.sendMessage({
          chat_id: chatId,
          text: '⚠️ Этот токен уже был использован ранее.\n\nСгенерируйте новую ссылку в личном кабинете:',
          reply_markup: {
            inline_keyboard: [
              [{ text: '🌐 Открыть личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` }],
            ],
          },
        });
        return;
      }

      if (new Date(linkToken.expiresAt).getTime() < Date.now()) {
        await telegramClient.sendMessage({
          chat_id: chatId,
          text: '⏰ Срок действия ссылки истек (10 минут).\n\nЗапросите новую ссылку в личном кабинете:',
          reply_markup: {
            inline_keyboard: [
              [{ text: '🌐 Открыть личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` }],
            ],
          },
        });
        return;
      }

      // 1:1 Invariant Guard: Prevent binding collisions and silent overwrites
      const existingChatBinding = await ydb.getItem('telegram_bindings', `chat:${chatId}`);
      if (existingChatBinding && existingChatBinding.userId !== linkToken.userId) {
        const maskedProfile = existingChatBinding.userEmail
          ? maskTelegramEmail(existingChatBinding.userEmail)
          : 'ранее привязанному профилю';
        logger.warn('Telegram binding collision rejected', {
          event: 'TELEGRAM_BIND_COLLISION',
          meta: {
            chatId,
            attemptedUserId: linkToken.userId,
            existingUserId: existingChatBinding.userId,
            existingEmail: maskedProfile,
          },
        });
        await telegramClient.sendMessage({
          chat_id: chatId,
          text: [
            `⚠️ <b>Конфликт привязки Telegram-аккаунта</b>`,
            ``,
            `Этот Telegram-аккаунт уже привязан к профилю <b>${escapeHtml(maskedProfile)}</b>.`,
            ``,
            `Платформа DomExit обеспечивает строгое разделение прав доступа (1:1). Чтобы перепривязать этот Telegram к другому пользователю:`,
            `1. Отправьте команду /unlink в этот чат, или`,
            `2. Нажмите кнопку отвязки ниже, затем повторите привязку.`,
          ].join('\n'),
          reply_markup: {
            inline_keyboard: [
              [{ text: '❌ Отвязать текущий профиль', callback_data: 'unlink' }],
              [{ text: '🌐 Открыть личный кабинет', url: `${cfg.PUBLIC_BASE_URL}/portal` }],
            ],
          },
        });
        return;
      }

      const existingUserBinding = await ydb.getItem('telegram_bindings', `user:${linkToken.userId}`);
      if (existingUserBinding && String(existingUserBinding.chatId) !== String(chatId)) {
        // Clean up stale previous chat binding to preserve strict 1:1 invariant
        await ydb.deleteItem('telegram_bindings', `chat:${existingUserBinding.chatId}`);
      }

      // Mark token used
      await ydb.putItem('telegram_link_tokens', {
        ...linkToken,
        used: true,
        usedAt: new Date().toISOString(),
        chatId: String(chatId),
        telegramUsername: msg.from?.username || '',
      });

      // Get user details
      const user = await ydb.getItem('users', linkToken.userId);

      // Save dual bindings in telegram_bindings
      const bindingData = {
        chatId: String(chatId),
        userId: linkToken.userId,
        userEmail: user?.email || linkToken.userEmail || '',
        role: user?.role || linkToken.role || 'client',
        assignedEmployeeId: user?.assignedEmployeeId || undefined,
        telegramUsername: msg.from?.username || '',
        firstName: msg.from?.first_name || '',
        lastName: msg.from?.last_name || '',
        notificationsEnabled: true,
        boundAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      await ydb.putItem('telegram_bindings', { ...bindingData, id: `chat:${chatId}` });
      await ydb.putItem('telegram_bindings', { ...bindingData, id: `user:${linkToken.userId}` });

      // Synchronize Telegram handle into user profile record
      if (user) {
        user.telegram = msg.from?.username ? `@${msg.from.username}` : (user.telegram || '');
        user.telegramUsername = msg.from?.username || user.telegramUsername || '';
        user.telegramChatId = String(chatId);
        user.telegramBotUsername = msg.from?.username || user.telegramBotUsername || '';
        user.updatedAt = new Date().toISOString();
        await ydb.putItem('users', user);
      }

      // Send Role-Tailored Russian Welcome
      let welcomeMsg = '';
      if (bindingData.role === 'owner') {
        welcomeMsg = [
          `👑 <b>Добро пожаловать в DomExit OS (Владелец)!</b>`,
          `Ваш профиль <b>${escapeHtml(bindingData.userEmail)}</b> успешно связан с Telegram.`,
          ``,
          `Вам доступны команды:`,
          `• /stats — Оперативная сводка по лотам и сделкам`,
          `• /tasks — Все открытые задачи и лоты без куратора`,
          `• /team — Статус кураторов и команды`,
          `• /menu — Главное командное меню`,
        ].join('\n');
      } else if (bindingData.role === 'employee') {
        welcomeMsg = [
          `💼 <b>Добро пожаловать в рабочее место куратора DomExit!</b>`,
          `Ваш рабочий аккаунт <b>${escapeHtml(bindingData.userEmail)}</b> успешно привязан.`,
          ``,
          `Сюда будут поступать новые лоты, запросы покупателей и сообщения клиентов.`,
          `Доступные команды:`,
          `• /mytasks — Ваши активные лоты в работе`,
          `• /chats — Сообщения по курируемым объектам`,
          `• /menu — Рабочее меню`,
        ].join('\n');
      } else {
        welcomeMsg = [
          `🤝 <b>Добро пожаловать в сервис уведомлений DomExit!</b>`,
          `Ваш аккаунт <b>${escapeHtml(bindingData.userEmail)}</b> успешно подключен.`,
          ``,
          `Здесь вы будете моментально узнавать о прогрессе вашей сделки, получать юридические отчеты и вести прямой защищенный диалог с персональным куратором.`,
          `Команда: /menu — Посмотреть статус`,
        ].join('\n');
      }

      await telegramClient.sendMessage({
        chat_id: chatId,
        text: welcomeMsg,
        reply_markup: {
          inline_keyboard: [[{ text: '📋 Главное меню', callback_data: 'menu' }]],
        },
      });
      return;
    }

    // Default /start without token: check linked user by telegramChatId FIRST
    const { user: linkedUser, effectiveBinding } = await resolveLinkedUserForChat(chatId, binding, ydb);
    if (effectiveBinding) {
      const role = effectiveBinding.role || 'client';
      const roleLabel = role === 'owner' ? 'Владелец' : role === 'employee' ? 'Куратор' : 'Клиент';
      const displayName =
        linkedUser?.name ||
        [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') ||
        linkedUser?.email ||
        effectiveBinding.userEmail ||
        'Пользователь';

      await showMainMenu(
        chatId,
        effectiveBinding,
        cfg,
        `👋 С возвращением, <b>${escapeHtml(displayName)}</b>! Ваша роль: <b>${roleLabel}</b>.`
      );
      return;
    }

    await telegramClient.sendMessage({
      chat_id: chatId,
      text: [
        `👋 Здравствуйте! Это официальный бот платформы <b>DomExit</b>.`,
        ``,
        `Для подключения уведомлений и управления сделками:`,
        `1. Авторизуйтесь на сайте DomExit: ${cfg.PUBLIC_BASE_URL}`,
        `2. Перейдите в личный кабинет.`,
        `3. Нажмите кнопку <b>«Подключить Telegram»</b>.`,
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Открыть сайт DomExit', url: cfg.PUBLIC_BASE_URL }]],
      },
    });
    return;
  }

  // Cancel pending action
  if (text === '/cancel') {
    if (binding?.activeReplyContext) {
      const updatedBinding = { ...binding };
      delete updatedBinding.activeReplyContext;
      await ydb.putItem('telegram_bindings', updatedBinding);
    }
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: 'Действие отменено.',
    });
    return;
  }

  // Command: /menu
  if (text === '/menu') {
    await showMainMenu(chatId, binding, cfg);
    return;
  }

  // Command: /stats
  if (text === '/stats') {
    await showStats(chatId, binding, ydb, cfg);
    return;
  }

  // Command: /tasks or /mytasks
  if (text === '/tasks' || text === '/mytasks') {
    await showTasks(chatId, binding, ydb, text, cfg);
    return;
  }

  // Command: /team
  if (text === '/team') {
    await showTeam(chatId, binding, ydb, cfg);
    return;
  }

  // Command: /mydeals
  if (text === '/mydeals') {
    await showMyDeals(chatId, binding, ydb, cfg);
    return;
  }

  // Command: /matches
  if (text === '/matches') {
    await showMatches(chatId, binding, ydb, cfg);
    return;
  }

  // Command: /queue
  if (text.startsWith('/queue')) {
    const parts = text.split(/\s+/);
    const lotCode = parts[1] || '';
    await showQueue(chatId, binding, ydb, lotCode, cfg);
    return;
  }

  // Command: /stage <lotCode>
  if (text.startsWith('/stage')) {
    const parts = text.split(/\s+/);
    const lotCode = parts[1] || '';
    await showStageMenu(chatId, binding, ydb, lotCode);
    return;
  }

  // Command: /demand
  if (text === '/demand') {
    await showDemand(chatId, binding, ydb, cfg);
    return;
  }

  // Command: /unlink
  if (text === '/unlink') {
    let userIdToClear = binding?.userId;
    if (binding) {
      await ydb.deleteItem('telegram_bindings', `chat:${chatId}`);
      await ydb.deleteItem('telegram_bindings', `user:${binding.userId}`);
    } else {
      const existingChat = await ydb.getItem('telegram_bindings', `chat:${chatId}`);
      if (existingChat) {
        await ydb.deleteItem('telegram_bindings', `chat:${chatId}`);
        if (existingChat.userId) {
          userIdToClear = existingChat.userId;
          await ydb.deleteItem('telegram_bindings', `user:${existingChat.userId}`);
        }
      }
    }
    if (userIdToClear) {
      await clearUserTelegramFields(ydb, userIdToClear);
    }
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: 'Ваш Telegram-аккаунт успешно отвязан от платформы DomExit.',
      reply_markup: {
        inline_keyboard: [[{ text: '🌐 Войти на сайт', url: cfg.PUBLIC_BASE_URL }]],
      },
    });
    return;
  }

  // Command: /ai or 🤖 AI-Консьерж
  if (text.startsWith('/ai') || text === '🤖 AI-Консьерж' || text === 'AI-Консьерж') {
    const config = await getAiLabConfig();
    const role = binding?.role || 'guest';
    if (!canUseAiFeature(config, 'aiConciergeRag', role)) {
      await telegramClient.sendMessage({
        chat_id: chatId,
        text: '🔒 Функция AI-Консьержа временно отключена или доступна только владельцу платформы.',
      });
      return;
    }

    const query = text.replace(/^\/ai\s*/i, '').trim();
    if (query && query !== '🤖 AI-Консьерж' && query !== 'AI-Консьерж') {
      await processTelegramConciergeQuery(chatId, query, binding);
      return;
    }

    if (binding) {
      binding.aiConciergeActive = true;
      binding.updatedAt = new Date().toISOString();
      await ydb.putItem('telegram_bindings', binding);
    }

    await telegramClient.sendMessage({
      chat_id: chatId,
      text: [
        `🤖 <b>AI-Консьерж DomExit</b>`,
        ``,
        `Я официальный ассистент по переуступкам ДДУ (214-ФЗ). Отвечу на ваши вопросы по:`,
        `• Безопасным расчетам через СБР и аккредитив`,
        `• Комиссиям (0% для продавца, 2.5% для покупателя)`,
        `• Проверке рисков банкротства по 61.2 ФЗ-127`,
        `• Подбору квартир в строящихся домах под ваш Buy-Box`,
        ``,
        `Напишите ваш вопрос прямо сюда или нажмите «✕ Выйти из AI-консьержа» для возврата к меню.`,
      ].join('\n'),
      reply_markup: {
        keyboard: [
          [{ text: '✕ Выйти из AI-консьержа' }],
          [{ text: 'Как работает переуступка ДДУ?' }, { text: 'Подобрать квартиру в Buy-Box' }],
        ],
        resize_keyboard: true,
      },
    });
    return;
  }

  // Exit AI Concierge mode
  if (text === '✕ Выйти из AI-консьержа' || text === '/exit_ai' || text === 'Выйти из AI-консьержа') {
    if (binding && binding.aiConciergeActive) {
      delete binding.aiConciergeActive;
      binding.updatedAt = new Date().toISOString();
      await ydb.putItem('telegram_bindings', binding);
    }
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: '👋 Вы вышли из режима AI-Консьержа. Возвращаю главное меню.',
      reply_markup: { remove_keyboard: true },
    });
    await showMainMenu(chatId, binding, cfg);
    return;
  }

  // AI Concierge Active Session Handler (when user sends normal text and didn't swipe-reply to curator)
  if (binding?.aiConciergeActive && !msg.reply_to_message?.message_id && !text.startsWith('/')) {
    await processTelegramConciergeQuery(chatId, text, binding);
    return;
  }

  // Native Telegram Reply Bridge: User swiped and replied to a bot message
  if (msg.reply_to_message?.message_id) {
    const parentMsgId = msg.reply_to_message.message_id;
    const mapRecord = await ydb.getItem('telegram_message_map', `msg:${chatId}:${parentMsgId}`);

    if (mapRecord && binding) {
      await relayBridgedMessage({
        lotCode: mapRecord.lotCode,
        dealId: mapRecord.dealId,
        threadChannel: mapRecord.threadChannel,
        senderUser: {
          id: binding.userId,
          role: binding.role,
          name: `${msg.from?.first_name || ''} ${msg.from?.last_name || ''}`.trim() || 'Пользователь',
        },
        text,
        source: 'telegram',
      });

      await telegramClient.sendMessage({
        chat_id: chatId,
        text: `✅ Сообщение по лоту #${escapeHtml(mapRecord.lotCode)} доставлено в чат на сайте!`,
      });
      return;
    }
  }

  // Active Reply Context (if user pressed "💬 Ответить" earlier)
  if (binding?.activeReplyContext) {
    const ctx = binding.activeReplyContext;
    if (ctx.expiresAt && ctx.expiresAt > Date.now()) {
      await relayBridgedMessage({
        lotCode: ctx.lotCode,
        threadChannel: ctx.threadChannel || 'seller_curator',
        senderUser: {
          id: binding.userId,
          role: binding.role,
          name: `${msg.from?.first_name || ''} ${msg.from?.last_name || ''}`.trim() || 'Пользователь',
        },
        text,
        source: 'telegram',
      });

      // Clear context
      const updatedBinding = { ...binding };
      delete updatedBinding.activeReplyContext;
      await ydb.putItem('telegram_bindings', updatedBinding);

      await telegramClient.sendMessage({
        chat_id: chatId,
        text: `✅ Сообщение по лоту #${escapeHtml(ctx.lotCode)} успешно отправлено в чат портала!`,
      });
      return;
    }
  }

  // Default fallback (Always respond politely with menu button)
  await telegramClient.sendMessage({
    chat_id: chatId,
    text: 'Команда не распознана. Введите /menu для вызова главного меню или /cancel для отмены.',
    reply_markup: {
      inline_keyboard: [[{ text: '📋 Главное меню', callback_data: 'menu' }]],
    },
  });
}

async function processTelegramConciergeQuery(
  chatId: string | number,
  query: string,
  binding: any
): Promise<void> {
  try {
    const res = await handleConciergeMessage({
      channel: 'telegram',
      telegramChatId: String(chatId),
      messageText: query,
      user: binding?.userId ? { id: binding.userId, role: binding.role } : undefined,
    });

    let msgText = res.replyRu;
    if (res.citations && res.citations.length > 0) {
      msgText +=
        '\n\n📚 <b>Источники:</b>\n' +
        res.citations.map((c) => `• <a href="https://domexit.ru${c.url}">${escapeHtml(c.title)}</a>`).join('\n');
    }

    const inlineKeyboard: any[] = [];
    if (res.suggestedBuyBox && binding?.userId) {
      inlineKeyboard.push([
        { text: '✓ Сохранить параметры в Buy-Box', callback_data: `concierge_save_bb:${res.sessionId}` },
      ]);
    }
    inlineKeyboard.push([
      { text: '👤 Позвать живого куратора', callback_data: `concierge_handoff:${res.sessionId}` },
    ]);

    await telegramClient.sendMessage({
      chat_id: chatId,
      text: msgText,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: inlineKeyboard },
    });
  } catch (err: any) {
    const isQuota = err.message === 'DAILY_CONCIERGE_QUOTA_EXCEEDED';
    const isTooLong = err.message === 'MESSAGE_TOO_LONG' || err.message === 'MESSAGE_TOO_LONG_MAX_600';
    await telegramClient.sendMessage({
      chat_id: chatId,
      text: isQuota
        ? '⚠️ Вы исчерпали дневной лимит сообщений AI-Консьержа. Для срочных вопросов вы можете связаться с куратором.'
        : isTooLong
        ? '⚠️ Сообщение слишком длинное (максимум 600 символов). Сократите вопрос и отправьте снова.'
        : `⚠️ Ошибка AI-Консьержа: ${escapeHtml(err.message)}`,
    });
  }
}

export async function processTelegramUpdate(update: any, ydb: any, cfg: any): Promise<void> {
  let currentChatId: number | string | undefined =
    update.message?.chat?.id || update.callback_query?.message?.chat?.id || update.callback_query?.from?.id;

  try {
    if (update.callback_query) {
      const cq = update.callback_query;
      currentChatId = cq.message?.chat?.id || cq.from?.id;
      let binding = currentChatId ? await findTelegramBindingByChat(currentChatId) : null;
      if (!binding && currentChatId) {
        const resolved = await resolveLinkedUserForChat(currentChatId, null, ydb);
        binding = resolved.effectiveBinding;
      }
      await handleTelegramCallback(cq, binding, ydb, cfg);
      return;
    }

    if (update.message) {
      const msg = update.message;
      currentChatId = msg.chat?.id;
      let binding = currentChatId ? await findTelegramBindingByChat(currentChatId) : null;
      if (!binding && currentChatId) {
        const resolved = await resolveLinkedUserForChat(currentChatId, null, ydb);
        binding = resolved.effectiveBinding;
      }
      await handleTelegramMessage(msg, binding, ydb, cfg);
      return;
    }
  } catch (err: any) {
    logger.error('Unhandled error in processTelegramUpdate', {
      event: 'TELEGRAM_HANDLER_ERROR',
      meta: { error: err.message, stack: err.stack },
    });
    if (currentChatId) {
      try {
        await telegramClient.sendMessage({
          chat_id: currentChatId,
          text: '⚠️ Произошла временная ошибка сервиса. Мы уже работаем над ее устранением. Попробуйте еще раз через минуту.',
        });
      } catch {}
    }
  }
}
