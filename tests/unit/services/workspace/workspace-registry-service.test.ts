import { describe, expect, it } from "vitest";
import { WorkspaceRegistryService } from "../../../../services/workspace/workspace-registry-service";

describe("WorkspaceRegistryService", () => {
	it("reuses the same workspace id when the same repository is opened twice", () => {
		const service = new WorkspaceRegistryService();
		const first = service.register({
			workspaceId: "ws-repo-id-1",
			repository: {
				id: "repo-1",
				name: "repo",
				rootPath: "/repo",
				repoId: "repo-id-1",
			},
		});
		const second = service.register({
			workspaceId: "ws-ignored",
			repository: {
				id: "repo-1b",
				name: "repo",
				rootPath: "/repo",
				repoId: "repo-id-1",
			},
		});

		expect(second.workspaceId).toBe(first.workspaceId);
	});

	it("reuses the same workspace id when the same rootPath matches but repoId is absent", () => {
		const service = new WorkspaceRegistryService();
		const first = service.register({
			workspaceId: "ws-path-1",
			repository: {
				id: "repo-1",
				name: "repo",
				rootPath: "/repo",
				repoId: null,
			},
		});
		const second = service.register({
			workspaceId: "ws-ignored",
			repository: {
				id: "repo-1b",
				name: "repo",
				rootPath: "/repo",
				repoId: null,
			},
		});

		expect(second.workspaceId).toBe(first.workspaceId);
	});

	const opened = (repoId: string | null, realPath: string) => ({
		workspaceId: `workspace:${repoId}`,
		repository: { id: "1", name: "r", rootPath: "/link", realPath, repoId },
	});

	it.each<[string, string | null, string, isSame: boolean]>([
		["the same repository, moved", "x", "/new", true],
		["another repository that was cloned at the same place", "y", "/x", true],
		["another repository", "y", "/y", false],
		["a repository without an id", null, "/y", true],
	])("a path that leads to %s", (_name, repoId, realPath, isSame) => {
		const service = new WorkspaceRegistryService();
		service.register(opened("x", "/x"));

		const again = service.register(opened(repoId, realPath));

		expect(again.workspaceId).toBe(isSame ? "workspace:x" : "workspace:y");
		expect(service.get("workspace:x").repoId).toBe(isSame ? repoId : "x");
	});
});
