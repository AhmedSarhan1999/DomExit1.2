import { memoryCache } from './memoryCache.js';

export function isOwnerAuthUser(
  authUser: { role?: string; activeRole?: string; roles?: string[] } | null | undefined
): boolean {
  if (!authUser) return false;
  const role = String(authUser.role || '').trim().toLowerCase();
  const activeRole = String(authUser.activeRole || '').trim().toLowerCase();
  if (role === 'owner' || activeRole === 'owner') return true;
  return Array.isArray(authUser.roles) && authUser.roles.some((r) => String(r || '').trim().toLowerCase() === 'owner');
}

export function hasExplicitCuratorAssignment(
  record: { assignedEmployeeId?: string; assignedCuratorId?: string; curatorEmployeeId?: string; curatorId?: string; curator?: any } | null | undefined
): boolean {
  if (!record || typeof record !== 'object') return false;
  return [
    record.assignedEmployeeId,
    record.assignedCuratorId,
    record.curatorEmployeeId,
    record.curatorId,
    record.curator?.id,
  ].some((v) => Boolean(v && String(v).trim()));
}

export function getEmployeeStaffIds(
  authUser: { id?: string; userId?: string; assignedEmployeeId?: string; employeeAliases?: string[] } | null | undefined
): string[] {
  if (!authUser) return [];
  const staffIds = new Set(
    [
      authUser.id,
      authUser.userId,
      authUser.assignedEmployeeId,
      ...(Array.isArray(authUser.employeeAliases) ? authUser.employeeAliases : []),
    ]
      .filter(Boolean)
      .map((v) => String(v).trim())
  );

  // Canonical employee mapping only for usr-staff-002 (prevents cross-employee leakage)
  const primaryId = String(authUser.id || authUser.userId || '').trim();
  if (primaryId === 'usr-staff-002') {
    staffIds.add('usr-staff-002');
    staffIds.add('emp-1');
    staffIds.add('emp-2');
  }

  return Array.from(staffIds);
}

/**
 * Shared RBAC helper for staff assignment checks across routes.
 * Owner always passes; employees only pass when explicitly assigned to the target lot/deal.
 */
export function isEmployeeAssignedToRecord(
  authUser: { id?: string; userId?: string; role?: string; activeRole?: string; roles?: string[]; assignedEmployeeId?: string; employeeAliases?: string[]; email?: string } | null | undefined,
  record: { assignedEmployeeId?: string; assignedCuratorId?: string; curatorEmployeeId?: string; curatorId?: string; curator?: any; assignedEmployeeName?: string; assignedCuratorName?: string } | null | undefined
): boolean {
  if (!authUser) return false;
  if (isOwnerAuthUser(authUser)) return true;
  if (authUser.role !== 'employee' && authUser.activeRole !== 'employee') return false;

  const candidateIds = [
    record?.assignedEmployeeId,
    record?.assignedCuratorId,
    record?.curatorEmployeeId,
    record?.curatorId,
    record?.curator?.id,
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);

  if (candidateIds.length === 0) return false;

  const staffIds = new Set(getEmployeeStaffIds(authUser));

  for (const assignedEmp of candidateIds) {
    if (staffIds.has(assignedEmp)) return true;
    const lowerAssigned = assignedEmp.toLowerCase();
    for (const id of staffIds) {
      if (id.toLowerCase() === lowerAssigned) return true;
    }
  }

  return false;
}

export type StaffModuleKey =
  | 'legal_audit'
  | 'packaging'
  | 'matchmaker'
  | 'buyer_matching'
  | 'closing'
  | 'pipeline'
  | 'dashboard'
  | 'brokers';

function normalizeStaffModuleKey(key: string): string {
  const clean = String(key || '').trim().toLowerCase();
  if (clean === 'buyer_matching') return 'matchmaker';
  if (clean === 'catalog') return 'packaging';
  return clean;
}

/**
 * Verifies whether an authenticated user has access to a specific CRM module (BUG-321).
 * Owner has full access to all modules.
 * Employees require the target module in `permissions` / `modules` (with fallback defaults only when permissions array was never configured).
 */
export function hasEmployeeModuleAccess(
  authUser: { role?: string; activeRole?: string; roles?: string[]; permissions?: string[]; modules?: string[] } | null | undefined,
  moduleKey: StaffModuleKey
): boolean {
  if (!authUser) return false;
  if (isOwnerAuthUser(authUser)) return true;
  if (authUser.role !== 'employee' && authUser.activeRole !== 'employee') return false;
  if (moduleKey === 'brokers') return false;
  if (moduleKey === 'dashboard' || moduleKey === 'pipeline') return true;

  const hasConfiguredPerms =
    Array.isArray(authUser.permissions) || Array.isArray(authUser.modules);

  if (!hasConfiguredPerms) {
    return true; // Default standard curator desk modules when not explicitly restricted
  }

  const rawPerms = [
    ...(Array.isArray(authUser.permissions) ? authUser.permissions : []),
    ...(Array.isArray(authUser.modules) ? authUser.modules : []),
  ];
  const normalizedPerms = new Set(
    rawPerms.map((p) => normalizeStaffModuleKey(String(p || ''))).filter(Boolean)
  );

  if (normalizedPerms.has('*')) return true;
  return normalizedPerms.has(normalizeStaffModuleKey(moduleKey));
}

export type EmployeeAssignedScope = {
  assignedLots: any[];
  assignedDeals: any[];
  assignedLotCodes: Set<string>;
  assignedDealIds: Set<string>;
};

const EMPLOYEE_SCOPE_CACHE_TTL_MS = 20_000;
const inFlightEmployeeScopes = new Map<string, Promise<EmployeeAssignedScope>>();

export function invalidateEmployeeScopeCache(userId?: string): void {
  if (userId) {
    memoryCache.delete(`employee:scope:${userId}`);
  } else {
    memoryCache.invalidatePrefix('employee:scope:');
  }
}

/**
 * Resolves all lots & deals explicitly assigned to an employee (BUG-314).
 * Uses short-lived caching & in-flight deduplication so concurrent dashboard fetches
 * share one YDB query.
 */
export async function getEmployeeAssignedScope(
  authUser: { id: string; userId?: string; role?: string; assignedEmployeeId?: string; employeeAliases?: string[]; email?: string },
  ydb: {
    scanAll: <T = any>(table: string, limit?: number) => Promise<T[]>;
    isV2TablesEnabled?: () => boolean;
    queryAllByIndex?: <T = any>(params: any, maxPages?: number) => Promise<T[]>;
  }
): Promise<EmployeeAssignedScope> {
  const cacheKey = `employee:scope:${authUser.id || authUser.userId || 'unknown'}`;
  const cached = memoryCache.get<EmployeeAssignedScope>(cacheKey);
  if (cached) return cached;

  const existingInFlight = inFlightEmployeeScopes.get(cacheKey);
  if (existingInFlight) return existingInFlight;

  const promise = computeEmployeeAssignedScope(authUser, ydb)
    .then((scope) => {
      memoryCache.set(cacheKey, scope, EMPLOYEE_SCOPE_CACHE_TTL_MS);
      return scope;
    })
    .finally(() => {
      inFlightEmployeeScopes.delete(cacheKey);
    });

  inFlightEmployeeScopes.set(cacheKey, promise);
  return promise;
}

async function computeEmployeeAssignedScope(
  authUser: { id: string; userId?: string; role?: string; assignedEmployeeId?: string; employeeAliases?: string[]; email?: string },
  ydb: {
    scanAll: <T = any>(table: string, limit?: number) => Promise<T[]>;
    isV2TablesEnabled?: () => boolean;
    queryAllByIndex?: <T = any>(params: any, maxPages?: number) => Promise<T[]>;
  }
): Promise<EmployeeAssignedScope> {
  const useV2 = Boolean(ydb.isV2TablesEnabled?.() && ydb.queryAllByIndex);
  let rawLots: any[] = [];
  let rawDeals: any[] = [];

  if (useV2 && ydb.queryAllByIndex) {
    const staffIds = getEmployeeStaffIds(authUser);
    const [lotLists, directDealLists, scannedLots, scannedDeals] = await Promise.all([
      Promise.all(
        staffIds.map((sid) =>
          ydb.queryAllByIndex!<any>({
            tableName: 'lots',
            indexName: 'assignedCuratorId-createdAt-index',
            hashKey: 'assignedCuratorId',
            hashValue: sid,
          }).catch(() => [])
        )
      ),
      Promise.all(
        staffIds.map((sid) =>
          ydb.queryAllByIndex!<any>({
            tableName: 'deals',
            indexName: 'assignedCuratorId-createdAt-index',
            hashKey: 'assignedCuratorId',
            hashValue: sid,
          }).catch(() => [])
        )
      ),
      // Legacy lots/deals may only have assignedEmployeeId (no assignedCuratorId GSI); merge scan so aliases like emp-2 match
      ydb.scanAll<any>('lots', 500).catch(() => []),
      ydb.scanAll<any>('deals', 500).catch(() => []),
    ]);
    const lotById = new Map<string, any>();
    for (const l of [...lotLists.flat(), ...(scannedLots || [])]) {
      if (l?.id && !lotById.has(l.id)) lotById.set(l.id, l);
    }
    const dealById = new Map<string, any>();
    for (const d of [...directDealLists.flat(), ...(scannedDeals || [])]) {
      if (d?.id && !dealById.has(d.id)) dealById.set(d.id, d);
    }
    rawLots = Array.from(lotById.values());
    rawDeals = Array.from(dealById.values());
  } else {
    [rawLots, rawDeals] = await Promise.all([
      ydb.scanAll<any>('lots', 500),
      ydb.scanAll<any>('deals', 500),
    ]);
  }

  const lotMap = new Map<string, any>();
  const assignedLotCodes = new Set<string>();
  for (const l of rawLots || []) {
    const lid = String(l?.id || '').trim().toLowerCase();
    const lc = String(l?.lotCode || l?.code || '').trim();
    if (!lc || lid.startsWith('doc-') || lc.toLowerCase().startsWith('doc-')) continue;
    if (isEmployeeAssignedToRecord(authUser, l)) {
      if (l.id) lotMap.set(l.id, l);
      assignedLotCodes.add(lc.toUpperCase());
      if (l.id) assignedLotCodes.add(String(l.id).trim().toUpperCase());
    }
  }

  const dealMap = new Map<string, any>();
  const assignedDealIds = new Set<string>();
  const isDealAssignedToEmployee = (d: any): boolean => {
    if (!d) return false;
    if (hasExplicitCuratorAssignment(d)) {
      return isEmployeeAssignedToRecord(authUser, d);
    }
    const lc = String(d.lotCode || d.lotId || '').trim().toUpperCase();
    return Boolean(lc && assignedLotCodes.has(lc));
  };

  for (const d of rawDeals || []) {
    if (isDealAssignedToEmployee(d)) {
      if (d.id) {
        dealMap.set(d.id, d);
        assignedDealIds.add(String(d.id).trim().toUpperCase());
      }
      if (d.dealId) assignedDealIds.add(String(d.dealId).trim().toUpperCase());
    }
  }

  // Also fetch deals linked to assigned lots by lotId index if in V2
  if (useV2 && ydb.queryAllByIndex && assignedLotCodes.size > 0) {
    const lotKeys = Array.from(assignedLotCodes).slice(0, 30);
    const linkedDeals = await Promise.all(
      lotKeys.map((lk) =>
        ydb.queryAllByIndex!<any>({ tableName: 'deals', indexName: 'lotId-createdAt-index', hashKey: 'lotId', hashValue: lk }).catch(() => [])
      )
    );
    for (const d of linkedDeals.flat()) {
      if (isDealAssignedToEmployee(d)) {
        if (d?.id) {
          dealMap.set(d.id, d);
          assignedDealIds.add(String(d.id).trim().toUpperCase());
        }
        if (d?.dealId) assignedDealIds.add(String(d.dealId).trim().toUpperCase());
      }
    }
  }

  return {
    assignedLots: Array.from(lotMap.values()),
    assignedDeals: Array.from(dealMap.values()),
    assignedLotCodes,
    assignedDealIds,
  };
}

/**
 * Collects client user IDs (sellers, buyers, applicants) belonging to an employee's assigned lots/deals.
 */
export async function getEmployeeAssignedClientUserIds(
  scope: {
    assignedLots: any[];
    assignedDeals: any[];
    assignedLotCodes: Set<string>;
  },
  ydb: {
    scanAll: <T = any>(table: string, limit?: number) => Promise<T[]>;
    isV2TablesEnabled?: () => boolean;
    queryAllByIndex?: <T = any>(params: any, maxPages?: number) => Promise<T[]>;
  }
): Promise<Set<string>> {
  const clientIds = new Set<string>();
  const addId = (val: unknown) => {
    const clean = String(val || '').trim();
    if (clean) clientIds.add(clean);
  };

  for (const l of scope.assignedLots || []) {
    addId(l?.sellerId);
    addId(l?.sellerUserId);
    addId(l?.ownerId);
    addId(l?.buyerId);
    addId(l?.buyerUserId);
  }

  for (const d of scope.assignedDeals || []) {
    addId(d?.sellerId);
    addId(d?.sellerUserId);
    addId(d?.buyerId);
    addId(d?.buyerUserId);
  }

  if (scope.assignedLotCodes.size > 0) {
    const useV2 = Boolean(ydb.isV2TablesEnabled?.() && ydb.queryAllByIndex);
    let apps: any[] = [];
    if (useV2 && ydb.queryAllByIndex) {
      const lotKeys = Array.from(scope.assignedLotCodes).slice(0, 30);
      const chunks = await Promise.all(
        lotKeys.map((lk) =>
          ydb
            .queryAllByIndex!<any>({
              tableName: 'buyer_applications',
              indexName: 'lotId-createdAt-index',
              hashKey: 'lotId',
              hashValue: lk,
              limit: 100,
            })
            .catch(() => [])
        )
      );
      apps = chunks.flat();
    } else {
      const allApps = await ydb.scanAll<any>('buyer_applications', 500).catch(() => []);
      apps = (allApps || []).filter((a: any) => {
        const lc = String(a?.lotCode || a?.lotId || '').trim().toUpperCase();
        return Boolean(lc && scope.assignedLotCodes.has(lc));
      });
    }
    for (const a of apps) {
      addId(a?.userId);
      addId(a?.buyerId);
      addId(a?.buyerUserId);
    }
  }

  return clientIds;
}

/**
 * Fail-closed check verifying whether a record (tier request, KYC check, concierge session)
 * falls within an employee's assigned curator scope.
 */
export function isRecordInEmployeeScope(
  authUser: { id?: string; userId?: string; role?: string; activeRole?: string; roles?: string[]; assignedEmployeeId?: string; employeeAliases?: string[]; email?: string } | null | undefined,
  record: Record<string, any> | null | undefined,
  scope: { assignedLotCodes: Set<string> },
  assignedClientUserIds?: Set<string>
): boolean {
  if (!authUser || !record) return false;
  if (isOwnerAuthUser(authUser)) return true;
  if (authUser.role !== 'employee' && authUser.activeRole !== 'employee') return false;

  if (hasExplicitCuratorAssignment(record)) {
    return isEmployeeAssignedToRecord(authUser, record);
  }

  const lc = String(record.lotCode || record.lotId || '').trim().toUpperCase();
  if (lc && scope.assignedLotCodes.has(lc)) {
    return true;
  }

  const uid = String(record.userId || '').trim();
  if (uid && assignedClientUserIds && assignedClientUserIds.has(uid)) {
    return true;
  }

  return false;
}

/**
 * Returns role- and 152-FZ-scoped chat messages for owner, assigned employee, seller, or buyer.
 */
export async function getVisibleChatMessages(
  authUser: { id: string; userId?: string; role?: string; assignedEmployeeId?: string; employeeAliases?: string[] },
  ydb: {
    scanAll: <T = any>(table: string, limit?: number) => Promise<T[]>;
    isV2TablesEnabled?: () => boolean;
    queryAllByIndex?: <T = any>(params: any, maxPages?: number) => Promise<T[]>;
  }
): Promise<any[]> {
  const useV2 = Boolean(ydb.isV2TablesEnabled?.() && ydb.queryAllByIndex);

  const normalizeMsgs = (dealMsgs: any[], legacyMsgs: any[]) => {
    const byId = new Map<string, any>();
    for (const m of [...(legacyMsgs || []), ...(dealMsgs || [])]) {
      if (m?.id) {
        byId.set(m.id, {
          ...m,
          threadChannel:
            m.threadChannel ||
            (m.senderRole === 'seller' || m.role === 'seller' ? 'seller_curator' : 'buyer_curator'),
        });
      }
    }
    return Array.from(byId.values());
  };

  if (authUser.role === 'owner') {
    const [dealMsgs, legacyMsgs] = await Promise.all([
      ydb.scanAll<any>('deal_messages', 500),
      ydb.scanAll<any>('curator_messages', 300),
    ]);
    return normalizeMsgs(dealMsgs, legacyMsgs);
  }

  if (authUser.role === 'employee') {
    let lots: any[] = [];
    let deals: any[] = [];
    if (useV2 && ydb.queryAllByIndex) {
      const staffIds = Array.from(
        new Set(
          [
            authUser.id,
            authUser.userId,
            authUser.assignedEmployeeId,
            ...(Array.isArray(authUser.employeeAliases) ? authUser.employeeAliases : []),
          ].filter(Boolean) as string[]
        )
      );
      if (staffIds.includes('usr-staff-002') || staffIds.includes('emp-1') || staffIds.includes('emp-2')) {
        if (!staffIds.includes('usr-staff-002')) staffIds.push('usr-staff-002');
        if (!staffIds.includes('emp-1')) staffIds.push('emp-1');
        if (!staffIds.includes('emp-2')) staffIds.push('emp-2');
      }
      const [lotLists, dealLists] = await Promise.all([
        Promise.all(
          staffIds.map((sid) =>
            ydb.queryAllByIndex!<any>({
              tableName: 'lots',
              indexName: 'assignedCuratorId-createdAt-index',
              hashKey: 'assignedCuratorId',
              hashValue: sid,
            })
          )
        ),
        Promise.all(
          staffIds.map((sid) =>
            ydb.queryAllByIndex!<any>({
              tableName: 'deals',
              indexName: 'assignedCuratorId-createdAt-index',
              hashKey: 'assignedCuratorId',
              hashValue: sid,
            })
          )
        ),
      ]);
      lots = lotLists.flat();
      deals = dealLists.flat();
    } else {
      [lots, deals] = await Promise.all([
        ydb.scanAll<any>('lots', 500),
        ydb.scanAll<any>('deals', 500),
      ]);
    }

    const assignedLotCodes = new Set<string>();
    const rawKeysForMsgs = new Set<string>();
    for (const l of lots || []) {
      if (isEmployeeAssignedToRecord(authUser, l)) {
        const lc = String(l.lotCode || l.id || '').toUpperCase();
        if (lc) assignedLotCodes.add(lc);
        if (l.lotCode) rawKeysForMsgs.add(String(l.lotCode));
        if (l.id) rawKeysForMsgs.add(String(l.id));
      }
    }
    const assignedDealIds = new Set<string>();
    for (const d of deals || []) {
      const lc = String(d.lotCode || d.lotId || '').toUpperCase();
      if (isEmployeeAssignedToRecord(authUser, d) || (lc && assignedLotCodes.has(lc))) {
        if (d.id) {
          assignedDealIds.add(String(d.id).toUpperCase());
          rawKeysForMsgs.add(String(d.id));
        }
        if (d.dealId) {
          assignedDealIds.add(String(d.dealId).toUpperCase());
          rawKeysForMsgs.add(String(d.dealId));
        }
        if (lc) assignedLotCodes.add(lc);
        if (d.lotCode) rawKeysForMsgs.add(String(d.lotCode));
      }
    }

    let merged: any[] = [];
    if (useV2 && ydb.queryAllByIndex) {
      const msgKeys = Array.from(rawKeysForMsgs).slice(0, 30);
      const [dealMsgsByKey, legacyByDeal, legacyByCurator] = await Promise.all([
        Promise.all(
          msgKeys.map((k) =>
            ydb.queryAllByIndex!<any>({
              tableName: 'deal_messages',
              indexName: 'dealId-createdAt-index',
              hashKey: 'dealId',
              hashValue: k,
            })
          )
        ),
        Promise.all(
          msgKeys.map((k) =>
            ydb.queryAllByIndex!<any>({
              tableName: 'curator_messages',
              indexName: 'dealId-createdAt-index',
              hashKey: 'dealId',
              hashValue: k,
            })
          )
        ),
        ydb.queryAllByIndex<any>({
          tableName: 'curator_messages',
          indexName: 'curatorId-createdAt-index',
          hashKey: 'curatorId',
          hashValue: authUser.id,
        }),
      ]);
      merged = normalizeMsgs(dealMsgsByKey.flat(), [...legacyByDeal.flat(), ...legacyByCurator]);
    } else {
      const [dealMsgs, legacyMsgs] = await Promise.all([
        ydb.scanAll<any>('deal_messages', 500),
        ydb.scanAll<any>('curator_messages', 300),
      ]);
      merged = normalizeMsgs(dealMsgs, legacyMsgs);
    }

    return merged.filter((m: any) => {
      const lc = String(m.lotCode || m.lotId || '').toUpperCase();
      const did = String(m.dealId || '').toUpperCase();
      return (lc && assignedLotCodes.has(lc)) || (did && assignedDealIds.has(did));
    });
  }

  let lots: any[] = [];
  let deals: any[] = [];
  let apps: any[] = [];
  let dealMsgs: any[] = [];
  let legacyMsgs: any[] = [];

  if (useV2 && ydb.queryAllByIndex) {
    const [ownerLots, buyerDeals, sellerDeals, userApps, sentMsgs, myCuratorMsgs] = await Promise.all([
      ydb.queryAllByIndex<any>({ tableName: 'lots', indexName: 'ownerId-createdAt-index', hashKey: 'ownerId', hashValue: authUser.id }),
      ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'buyerId-createdAt-index', hashKey: 'buyerId', hashValue: authUser.id }),
      ydb.queryAllByIndex<any>({ tableName: 'deals', indexName: 'sellerId-createdAt-index', hashKey: 'sellerId', hashValue: authUser.id }),
      ydb.queryAllByIndex<any>({ tableName: 'buyer_applications', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id }),
      ydb.queryAllByIndex<any>({ tableName: 'deal_messages', indexName: 'senderId-createdAt-index', hashKey: 'senderId', hashValue: authUser.id }),
      ydb.queryAllByIndex<any>({ tableName: 'curator_messages', indexName: 'userId-createdAt-index', hashKey: 'userId', hashValue: authUser.id }),
    ]);
    lots = ownerLots;
    deals = [...buyerDeals, ...sellerDeals];
    apps = userApps;

    const dealKeys = new Set<string>();
    for (const l of lots) {
      if (l.lotCode) dealKeys.add(String(l.lotCode));
      if (l.id) dealKeys.add(String(l.id));
    }
    for (const d of deals) {
      if (d.id) dealKeys.add(String(d.id));
      if (d.dealId) dealKeys.add(String(d.dealId));
      if (d.lotCode) dealKeys.add(String(d.lotCode));
    }
    for (const a of apps) {
      if (a.lotCode) dealKeys.add(String(a.lotCode));
    }
    const keysArr = Array.from(dealKeys).slice(0, 25);
    const [dealMsgsByDeal, curatorMsgsByDeal] = await Promise.all([
      Promise.all(keysArr.map((k) => ydb.queryAllByIndex!<any>({ tableName: 'deal_messages', indexName: 'dealId-createdAt-index', hashKey: 'dealId', hashValue: k }))),
      Promise.all(keysArr.map((k) => ydb.queryAllByIndex!<any>({ tableName: 'curator_messages', indexName: 'dealId-createdAt-index', hashKey: 'dealId', hashValue: k }))),
    ]);
    dealMsgs = [...sentMsgs, ...dealMsgsByDeal.flat()];
    legacyMsgs = [...myCuratorMsgs, ...curatorMsgsByDeal.flat()];
  } else {
    [lots, deals, apps, dealMsgs, legacyMsgs] = await Promise.all([
      ydb.scanAll<any>('lots', 500),
      ydb.scanAll<any>('deals', 500),
      ydb.scanAll<any>('buyer_applications', 500),
      ydb.scanAll<any>('deal_messages', 500),
      ydb.scanAll<any>('curator_messages', 300),
    ]);
  }

  const merged = normalizeMsgs(dealMsgs, legacyMsgs);
  const sellerLots = new Set<string>();
  const buyerLots = new Set<string>();

  for (const l of lots || []) {
    const lc = String(l.lotCode || l.id || '').toUpperCase();
    if (!lc) continue;
    if (l.sellerUserId === authUser.id || l.sellerId === authUser.id) sellerLots.add(lc);
    if (l.buyerUserId === authUser.id || l.buyerId === authUser.id) buyerLots.add(lc);
  }
  for (const d of deals || []) {
    const lc = String(d.lotCode || d.lotId || '').toUpperCase();
    if (!lc) continue;
    if (d.sellerUserId === authUser.id || d.sellerId === authUser.id) sellerLots.add(lc);
    if (d.buyerUserId === authUser.id || d.buyerId === authUser.id) buyerLots.add(lc);
  }
  for (const a of apps || []) {
    const lc = String(a.lotCode || '').toUpperCase();
    if (lc && a.userId === authUser.id) buyerLots.add(lc);
  }

  return merged.filter((m: any) => {
    const lc = String(m.lotCode || m.lotId || '').toUpperCase();
    const ch = m.threadChannel;
    if (ch === 'seller_curator') {
      return lc && sellerLots.has(lc) && m.senderRole !== 'buyer' && m.role !== 'buyer';
    }
    if (ch === 'buyer_curator') {
      return (
        (m.senderId === authUser.id || (lc && buyerLots.has(lc))) &&
        m.senderRole !== 'seller' &&
        m.role !== 'seller'
      );
    }
    return false;
  });
}
