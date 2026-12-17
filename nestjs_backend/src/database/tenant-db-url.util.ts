import { EncryptionService } from '../common/utils/encryption.service';

export interface CompanyDbConfig {
  id: string;
  dbUrl: string | null;
  dbPassword?: string | null;
  dbUser?: string | null;
  dbHost?: string | null;
  dbPort?: number | null;
  dbName?: string | null;
}

/**
 * Resolves the tenant PostgreSQL connection URL for a company,
 * decrypting and reconstructing the URL when `dbPassword` is encrypted.
 */
export function resolveCompanyDbUrl(
  company: CompanyDbConfig,
  encryptionService: EncryptionService,
): string | null {
  let dbUrl = company.dbUrl;
  if (!dbUrl) return null;

  if (company.dbPassword) {
    const plainPassword = encryptionService.decrypt(company.dbPassword);
    const encodedPassword = encodeURIComponent(String(plainPassword));

    if (company.dbUser && company.dbHost && company.dbName) {
      const port = company.dbPort || 5432;
      const encodedUser = encodeURIComponent(company.dbUser);
      const encodedHost = company.dbHost;
      const encodedDbName = encodeURIComponent(company.dbName);
      dbUrl = `postgresql://${encodedUser}:${encodedPassword}@${encodedHost}:${port}/${encodedDbName}?schema=public&connection_limit=3&pool_timeout=15`;
    }
  }

  return dbUrl;
}
