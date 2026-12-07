import { dump as dumpYaml, load as parseYaml } from "js-yaml";

export interface ArtifactDigest {
	sha512: string;
	size: number;
}

interface ManifestFile extends ArtifactDigest {
	url: string;
}

interface Manifest {
	path?: string;
	sha512?: string;
	files: ManifestFile[];
	[key: string]: unknown;
}

/**
 * electron-builder writes latest-mac.yml while packaging, before the DMGs are
 * signed, notarized and stapled, which changes their bytes. Recompute every
 * files[] digest and size from the final artifacts (`digestOf(fileName)`),
 * and the top-level sha512 from whichever file `path` names, so the published
 * manifest describes what users actually download.
 */
export function refreshManifestDigests(
	raw: string,
	digestOf: (fileName: string) => ArtifactDigest,
): string {
	const doc = parseYaml(raw) as Manifest | undefined;
	if (!doc || typeof doc !== "object" || !Array.isArray(doc.files)) {
		throw new Error("manifest has no files[]");
	}
	const files = doc.files.map((file) => {
		let digest: ArtifactDigest;
		try {
			digest = digestOf(file.url);
		} catch (error) {
			throw new Error(
				`cannot digest ${file.url}: ${error instanceof Error ? error.message : error}`,
			);
		}
		return { ...file, sha512: digest.sha512, size: digest.size };
	});
	const top = files.find((f) => f.url === doc.path);
	const refreshed: Manifest = {
		...doc,
		...(top ? { sha512: top.sha512 } : {}),
		files,
	};
	return dumpYaml(refreshed, { lineWidth: -1, quotingType: "'" });
}
