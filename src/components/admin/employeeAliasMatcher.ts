export interface EmployeeIdentityLike {
  id?: string | null;
  assignedEmployeeId?: string | null;
  employeeAliases?: Array<string | null | undefined> | null;
}

export interface AssignableRecordLike {
  assignedEmployeeId?: string | null;
  assignedCuratorId?: string | null;
  curatorEmployeeId?: string | null;
  curatorId?: string | null;
}

const STAFF_ALIAS_GROUP = ['usr-staff-002', 'emp-1', 'emp-2'];

/**
 * Builds the canonical set of employee aliases for matching lots, deals, and logs
 * against user/employee identities (including usr-staff-002 <-> emp-1/emp-2).
 */
export function getEmployeeAliases(identity: EmployeeIdentityLike | null | undefined): Set<string> {
  const aliases = new Set<string>();
  if (!identity) return aliases;

  const rawValues = [
    identity.id,
    identity.assignedEmployeeId,
    ...(Array.isArray(identity.employeeAliases) ? identity.employeeAliases : []),
  ];

  for (const raw of rawValues) {
    const trimmed = String(raw || '').trim();
    if (trimmed) {
      aliases.add(trimmed);
    }
  }

  if (STAFF_ALIAS_GROUP.some((id) => aliases.has(id))) {
    for (const id of STAFF_ALIAS_GROUP) {
      aliases.add(id);
    }
  }

  return aliases;
}

/**
 * Checks whether a lot or deal record is assigned to any alias in `aliases`,
 * inspecting assignedEmployeeId, assignedCuratorId, curatorEmployeeId, and curatorId.
 */
export function matchesEmployeeAliases(
  record: AssignableRecordLike | null | undefined,
  aliases: Set<string>
): boolean {
  if (!record || aliases.size === 0) return false;
  const candidates = [
    record.assignedEmployeeId,
    record.assignedCuratorId,
    record.curatorEmployeeId,
    record.curatorId,
  ];
  return candidates.some((val) => {
    const trimmed = String(val || '').trim();
    return Boolean(trimmed && aliases.has(trimmed));
  });
}
