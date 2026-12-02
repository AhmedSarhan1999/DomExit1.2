import { CompanyLegalProfile } from '../../types';
import { DatabaseGateway } from '../DatabaseGateway';
import { COMPANY_PROFILE } from '../../config/companyProfile';

const COLLECTION = 'platform_settings';
const PROFILE_ID = 'company_legal_profile';

export const DEFAULT_COMPANY_LEGAL_PROFILE: CompanyLegalProfile = {
  id: PROFILE_ID,
  fullName: COMPANY_PROFILE.name,
  shortName: COMPANY_PROFILE.shortName,
  entityType: COMPANY_PROFILE.entityType,
  inn: COMPANY_PROFILE.inn,
  kpp: COMPANY_PROFILE.kpp,
  ogrn: COMPANY_PROFILE.ogrn,
  legalAddress: COMPANY_PROFILE.legalAddress,
  postalAddress: COMPANY_PROFILE.postalAddress,
  generalDirector: COMPANY_PROFILE.generalDirector,
  dpoName: COMPANY_PROFILE.dpoName,
  privacyEmail: COMPANY_PROFILE.privacyEmail,
  officialPhone: COMPANY_PROFILE.supportPhone,
  bankName: COMPANY_PROFILE.bankName,
  bik: COMPANY_PROFILE.bik,
  checkingAccount: COMPANY_PROFILE.checkingAccount,
  correspondentAccount: COMPANY_PROFILE.correspondentAccount,
  updatedAt: '2026-01-15T00:00:00.000Z',
};

export class CompanyProfileRepository {
  static async getProfile(): Promise<CompanyLegalProfile> {
    const existing = await DatabaseGateway.getById<CompanyLegalProfile>(COLLECTION, PROFILE_ID, [DEFAULT_COMPANY_LEGAL_PROFILE]);
    return existing || DEFAULT_COMPANY_LEGAL_PROFILE;
  }

  static async updateProfile(profile: Partial<CompanyLegalProfile>): Promise<CompanyLegalProfile> {
    const current = await this.getProfile();
    const updated: CompanyLegalProfile = {
      ...current,
      ...profile,
      id: PROFILE_ID,
      updatedAt: new Date().toISOString(),
    };
    await DatabaseGateway.save<CompanyLegalProfile>(COLLECTION, updated);
    return updated;
  }
}
