import { UserProfile } from '../../types';
import { DatabaseGateway } from '../DatabaseGateway';
import { AuditLogsRepository } from './AuditLogsRepository';

const COLLECTION = 'users';

export const PROD_SYSTEM_USERS: UserProfile[] = [];

export class UsersRepository {
  static async getAll(): Promise<UserProfile[]> {
    const raw = await DatabaseGateway.getAll<UserProfile>(COLLECTION, PROD_SYSTEM_USERS);

    // Deduplicate by email / id
    const seen = new Set<string>();
    const deduped: UserProfile[] = [];
    for (const u of raw) {
      const email = (u.email || '').toLowerCase().trim();
      const key = email || u.id;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      deduped.push(u);
    }

    return deduped;
  }

  static async getById(userId: string): Promise<UserProfile | null> {
    if (!userId) return null;
    const direct = await DatabaseGateway.getById<UserProfile>(COLLECTION, userId, []);
    if (direct) return direct;
    const all = await this.getAll();
    return all.find((u) => u.id === userId) || null;
  }

  static async getByClientCode(clientCode: string): Promise<UserProfile | null> {
    if (!clientCode) return null;
    const clean = clientCode.trim().toUpperCase();
    const all = await this.getAll();
    return all.find((u) => u.clientCode?.trim().toUpperCase() === clean) || null;
  }

  static async getByEmail(email: string): Promise<UserProfile | null> {
    if (!email) return null;
    const clean = email.trim().toLowerCase();
    const all = await this.getAll();
    return all.find((u) => u.email?.trim().toLowerCase() === clean) || null;
  }

  static async save(user: UserProfile): Promise<UserProfile> {
    await DatabaseGateway.save<UserProfile>(COLLECTION, user);
    return user;
  }

  static async add(user: Partial<UserProfile>): Promise<UserProfile> {
    const newUser: UserProfile = {
      id: user.id || `usr-${Date.now()}`,
      clientCode: user.clientCode || `DEX-${Math.floor(100000 + Math.random() * 900000)}`,
      name: user.name || 'Новый Пользователь',
      email: user.email || '',
      phone: user.phone || '+7 (911) 000-00-00',
      telegram: user.telegram || '',
      photoURL: user.photoURL,
      role: user.role || 'buyer',
      roles: (user.roles as UserProfile['roles']) || [(user.role as any) || 'buyer'],
      activeRole: user.activeRole || user.role || 'buyer',
      isPartnerApproved: user.isPartnerApproved ?? (user.role === 'owner'),
      isInvestorApproved: user.isInvestorApproved ?? (user.role === 'owner'),
      partnerRefCode: user.partnerRefCode || `PARTNER-${Math.floor(1000 + Math.random() * 9000)}`,
      assignedEmployeeId: user.assignedEmployeeId,
      favorites: user.favorites || [],
      registeredAt: user.registeredAt || new Date().toISOString(),
      activeDealId: user.activeDealId,
      investorPackagePreference: user.investorPackagePreference,
    };

    const created = await DatabaseGateway.create<UserProfile>(COLLECTION, newUser);
    return created || newUser;
  }

  static async updateRole(
    userId: string,
    newRole: string,
    operatorName: string = 'Владелец платформы'
  ): Promise<UserProfile | null> {
    const user = await this.getById(userId);
    if (!user) return null;

    const oldRole = user.activeRole || user.role || 'buyer';
    if (newRole === 'buyer' || newRole === 'seller') {
      user.activeRole = 'buyer';
      user.role = 'buyer';
      user.roles = ['buyer', 'seller'];
    } else {
      user.activeRole = newRole;
      user.role = newRole === 'owner' ? 'admin' : newRole;
      if (!user.roles.includes(newRole as any)) {
        user.roles.push(newRole as any);
      }
    }

    if (newRole === 'partner') {
      user.isPartnerApproved = true;
    }
    if (newRole === 'owner') {
      user.isPartnerApproved = true;
      user.roles = ['owner', 'employee', 'partner', 'seller', 'buyer'];
    }

    await DatabaseGateway.save<UserProfile>(COLLECTION, user);

    await AuditLogsRepository.addLog({
      operatorName,
      operatorRole: 'owner',
      actionType: 'employee_created_modified',
      title: `Изменена роль пользователя: ${user.name} (${user.email || user.clientCode})`,
      description: `Роль изменена с [${oldRole}] на [${newRole}]. Обновлены права доступа в системе.`,
    });

    return user;
  }

  static async updateAgreedPolicyVersion(userId: string, version: string = '2026.1'): Promise<UserProfile | null> {
    const user = await this.getById(userId);
    if (!user) return null;
    user.agreedPolicyVersion = version;
    await DatabaseGateway.save<UserProfile>(COLLECTION, user);
    return user;
  }
}
