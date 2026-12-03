import { Employee } from '../../types';
import { DatabaseGateway } from '../DatabaseGateway';
import { apiClient } from '../../services/apiClient';

const COLLECTION = 'employees';

export const PROD_SYSTEM_EMPLOYEES: Employee[] = [];

export type CuratorUserOrIds =
  | string
  | null
  | undefined
  | Array<string | null | undefined>
  | {
      id?: string;
      assignedEmployeeId?: string;
      employeeAliases?: string[];
    };

export function getExpandedCuratorIds(userOrIds: CuratorUserOrIds): Set<string> {
  const rawIds: string[] = [];
  if (Array.isArray(userOrIds)) {
    for (const v of userOrIds) {
      if (v) rawIds.push(String(v).trim());
    }
  } else if (userOrIds && typeof userOrIds === 'object') {
    if (userOrIds.id) rawIds.push(String(userOrIds.id).trim());
    if (userOrIds.assignedEmployeeId) rawIds.push(String(userOrIds.assignedEmployeeId).trim());
    if (Array.isArray(userOrIds.employeeAliases)) {
      for (const alias of userOrIds.employeeAliases) {
        if (alias) rawIds.push(String(alias).trim());
      }
    }
  } else if (userOrIds) {
    rawIds.push(String(userOrIds).trim());
  }

  const expanded = new Set<string>();
  for (const id of rawIds) {
    if (!id) continue;
    expanded.add(id);
    const lower = id.toLowerCase();
    expanded.add(lower);
    if (lower === 'usr-staff-002') {
      expanded.add('emp-1');
      expanded.add('emp-2');
    } else if (lower === 'emp-1' || lower === 'emp-2') {
      expanded.add('usr-staff-002');
    }
  }
  return expanded;
}

export function matchesCuratorId(
  record:
    | {
        assignedEmployeeId?: string;
        assignedCuratorId?: string;
        curatorEmployeeId?: string;
        curatorId?: string;
      }
    | null
    | undefined,
  userOrIds: CuratorUserOrIds
): boolean {
  if (!record) return false;
  const ids = getExpandedCuratorIds(userOrIds);
  if (ids.size === 0) return false;
  const candidates = [
    record.assignedEmployeeId,
    record.assignedCuratorId,
    record.curatorEmployeeId,
    record.curatorId,
  ]
    .map((x) => String(x || '').trim())
    .filter(Boolean);
  return candidates.some((c) => ids.has(c) || ids.has(c.toLowerCase()));
}

export class EmployeesRepository {
  static async getAll(): Promise<Employee[]> {
    const raw = await DatabaseGateway.getAll<Employee>(COLLECTION, PROD_SYSTEM_EMPLOYEES);
    return raw.filter((e) => {
      const email = (e.email || '').toLowerCase().trim();
      return !email.includes('test');
    });
  }

  static async getAssignableCurators(options?: { allowEmployeesFallback?: boolean }): Promise<Employee[]> {
    try {
      const res = await apiClient.get<{ items: Employee[] }>('/api/data/curators');
      if (res && Array.isArray(res.items) && res.items.length > 0) {
        const seen = new Set<string>();
        return res.items.filter((e) => {
          const email = (e.email || '').toLowerCase().trim();
          if (email.includes('test')) return false;
          const key = (e.id || email).toLowerCase();
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      }
      if (!options?.allowEmployeesFallback) {
        return [];
      }
    } catch {
      if (!options?.allowEmployeesFallback) {
        return [];
      }
    }
    return this.getAll();
  }

  static async getById(
    employeeId: string,
    options?: { allowEmployeesFallback?: boolean }
  ): Promise<Employee | null> {
    if (!employeeId) return null;
    const ids = getExpandedCuratorIds(employeeId);
    const curators = await this.getAssignableCurators(options);
    const curatorMatch = curators.find((e) => {
      const eId = String(e.id || '').trim();
      const empId = String((e as any).assignedEmployeeId || '').trim();
      return (
        (eId && (ids.has(eId) || ids.has(eId.toLowerCase()))) ||
        (empId && (ids.has(empId) || ids.has(empId.toLowerCase())))
      );
    });
    if (curatorMatch) return curatorMatch;

    if (!options?.allowEmployeesFallback) {
      return null;
    }

    try {
      const all = await this.getAll();
      return (
        all.find((e) => {
          const eId = String(e.id || '').trim();
          const empId = String((e as any).assignedEmployeeId || '').trim();
          return (
            (eId && (ids.has(eId) || ids.has(eId.toLowerCase()))) ||
            (empId && (ids.has(empId) || ids.has(empId.toLowerCase())))
          );
        }) || null
      );
    } catch {
      return null;
    }
  }

  static async getByEmail(email: string): Promise<Employee | null> {
    if (!email) return null;
    const all = await this.getAll();
    const clean = email.trim().toLowerCase();
    return all.find((e) => e.email.trim().toLowerCase() === clean) || null;
  }

  static async isEmployeeEmail(email?: string): Promise<boolean> {
    if (!email) return false;
    const clean = email.trim().toLowerCase();
    const emp = await this.getByEmail(clean);
    return !!(emp && emp.status !== 'suspended');
  }

  static async add(employee: Partial<Employee>): Promise<Employee> {
    const newEmp: Employee = {
      id: employee.id || `emp-${Date.now()}`,
      name: employee.name || 'Специалист DomExit',
      email: employee.email || '',
      role: employee.role || 'Ведущий куратор отдела выходов',
      phone: employee.phone || '',
      telegram: employee.telegram || '',
      whatsapp: employee.whatsapp || '',
      photoUrl: employee.photoUrl || '',
      bio:
        employee.bio ||
        'Сертифицированный специалист по сделкам с уступкой прав по 214-ФЗ и аккредитивным расчетам.',
      activeLotsCount: employee.activeLotsCount || 0,
      closedDealsCount: employee.closedDealsCount || 0,
      avgSpeedDays: employee.avgSpeedDays || 0,
      status: employee.status || 'active',
      permissions: employee.permissions || ['legal_audit', 'packaging', 'matchmaker', 'closing'],
    };
    const created = await DatabaseGateway.create<Employee>(COLLECTION, newEmp);
    return created || newEmp;
  }

  static async update(employee: Employee): Promise<Employee> {
    await DatabaseGateway.save<Employee>(COLLECTION, employee);
    return employee;
  }

  static async toggleStatus(employeeId: string): Promise<Employee | null> {
    const emp = await this.getById(employeeId);
    if (!emp) return null;
    emp.status = emp.status === 'active' ? 'suspended' : 'active';
    await DatabaseGateway.save<Employee>(COLLECTION, emp);
    return emp;
  }

  static async delete(employeeId: string): Promise<boolean> {
    return DatabaseGateway.remove(COLLECTION, employeeId);
  }
}
