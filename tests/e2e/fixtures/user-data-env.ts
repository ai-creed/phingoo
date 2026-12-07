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

/**
 * The legacy-migration seam moves data under AI14ALL_E2E_APPDATA_PATH and
 * cleans logs/cache under AI14ALL_E2E_HOME_PATH. Only a launch that seeds its
 * own temp folders may set them; one inherited from the shell would reach every
 * ordinary launch through `...process.env`. Called by the e2e global setup.
 */
export function dropInheritedE2eSeam(env: NodeJS.ProcessEnv): void {
	delete env.AI14ALL_E2E_APPDATA_PATH;
	delete env.AI14ALL_E2E_HOME_PATH;
	delete env.AI14ALL_E2E_LEGACY_RUNNING;
	delete env.AI14ALL_E2E_AUTO_ACK_NOTICES;
}
