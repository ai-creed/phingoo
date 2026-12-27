export type Repository = {
	id: string;
	name: string;
	// As it was opened, so it can lead to the folder through a link.
	rootPath: string;
	// The folder itself. Only a repository that was opened has it.
	realPath?: string;
	// Populated on successful runtime loads via git config --local.
	// Null only when repo identity resolution fails or for backward compatibility.
	repoId: string | null;
};
