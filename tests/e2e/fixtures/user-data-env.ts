/**
 * Launches spread `process.env`; a developer shell that exports
 * PHINGOO_USER_DATA_PATH (or the legacy AI14ALL_USER_DATA_PATH) would otherwise hand every launch the real userData
 * (see tests/unit/testing/e2e-launch-isolation.test.ts). Called by the e2e
 * global setup.
 */
export function dropInheritedUserDataPath(env: NodeJS.ProcessEnv): void {
	delete env.PHINGOO_USER_DATA_PATH;
	delete env.AI14ALL_USER_DATA_PATH;
}
