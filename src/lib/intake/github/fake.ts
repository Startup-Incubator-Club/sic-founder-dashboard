/**
 * In-memory GithubClient for tests and GITHUB_APP_MODE=fake. Same filters as the real
 * client (merged/closed since, production only, issues without PRs), no network.
 */
import {
  isProductionEnvironment,
  splitRepo,
  type ClosedIssue,
  type GithubClient,
  type GithubRepo,
  type MergedPull,
  type ProductionDeployment,
} from "./client";

export type FakeRepoData = {
  pulls?: MergedPull[];
  deployments?: ProductionDeployment[];
  issues?: ClosedIssue[];
};

export class FakeGithubClient implements GithubClient {
  /** Every call, in order, e.g. "pulls:acme/app". */
  readonly calls: string[] = [];

  constructor(
    private readonly repos: GithubRepo[] = [],
    private readonly data: Record<string, FakeRepoData> = {},
  ) {}

  private repo(full: string): FakeRepoData {
    splitRepo(full);
    return this.data[full] ?? {};
  }

  async listInstallationRepos(): Promise<GithubRepo[]> {
    this.calls.push("repos");
    return this.repos.map((r) => ({ ...r }));
  }

  async listMergedPullsSince(repo: string, since: Date): Promise<MergedPull[]> {
    this.calls.push(`pulls:${repo}`);
    return (this.repo(repo).pulls ?? []).filter((p) => Date.parse(p.mergedAt) >= since.getTime());
  }

  async listProductionDeploymentsSince(repo: string, since: Date): Promise<ProductionDeployment[]> {
    this.calls.push(`deployments:${repo}`);
    return (this.repo(repo).deployments ?? []).filter(
      (d) => isProductionEnvironment(d.environment) && Date.parse(d.createdAt) >= since.getTime(),
    );
  }

  async listClosedIssuesSince(repo: string, since: Date): Promise<ClosedIssue[]> {
    this.calls.push(`issues:${repo}`);
    return (this.repo(repo).issues ?? []).filter((i) => Date.parse(i.closedAt) >= since.getTime());
  }
}
