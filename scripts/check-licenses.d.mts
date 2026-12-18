export interface DevOnlyException {
  readonly license: string;
  readonly reason: string;
}

export interface LockfilePackageEntry {
  version?: string;
  dev?: boolean;
  license?: string;
  [key: string]: unknown;
}

export interface LockfileData {
  packages?: Record<string, LockfilePackageEntry>;
  [key: string]: unknown;
}

export interface LicenseViolation {
  packagePath: string;
  version: string;
  dev: boolean;
  license: string;
  reason: string;
}

export interface LicenseCheckResult {
  checked: number;
  allowlisted: number;
  exceptions: number;
  violations: LicenseViolation[];
}

export declare const ALLOWED_LICENSES: Set<string>;
export declare const DEV_ONLY_EXCEPTIONS: Readonly<Record<string, DevOnlyException>>;

export declare function isAllowedLicenseExpression(license: unknown): boolean;
export declare function extractPackageName(packagePath: string): string | null;
export declare function checkLockfileLicenses(lockfile: unknown): LicenseCheckResult;
export declare function formatViolation(violation: LicenseViolation): string;
export declare function checkLockfileFile(filePath: string): LicenseCheckResult;
