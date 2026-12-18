export async function readCloud(evidence, githubGet, sonarGet) {
  const { repository, pullRequest, candidateSha } = evidence;
  const prEndpoint = `repos/${repository}/pulls/${pullRequest}`;
  const checkName = 'SonarCloud Code Analysis';

  async function readPull() {
    const pull = await githubGet(prEndpoint);
    if (pull?.head?.sha !== candidateSha) {
      return `head SHA does not match ${candidateSha} (saw ${pull?.head?.sha ?? 'no SHA'})`;
    }
    if (pull.head.repo?.full_name !== repository || pull.base?.repo?.full_name !== repository) {
      return `head and base must belong to ${repository}`;
    }
    if (pull.head.ref !== 'repair/radio-tab-entry' &&
        pull.head.ref !== `repair/overnight-${pull.head.sha.slice(0, 12)}`) {
      return 'head branch must identify this Tab Shift repair';
    }
    return null;
  }

  let stage = 'GitHub PR lookup';
  try {
    const pullDetail = await readPull();
    if (pullDetail) return `GitHub PR: ${pullDetail}`;

    stage = 'GitHub check lookup';
    const commitEndpoint = `repos/${repository}/commits/${candidateSha}/check-runs`;
    const query = `check_name=${encodeURIComponent(checkName)}&filter=latest&per_page=100`;
    const response = await githubGet(`${commitEndpoint}?${query}`);
    const runs = response?.check_runs;
    if (!Array.isArray(runs) || response.total_count > runs.length) {
      return 'GitHub did not return a complete set of check runs';
    }

    const matchingRuns = runs.filter((run) =>
      run?.name === checkName && run.app?.id === 12526 && run.app?.slug === 'sonarqubecloud',
    );
    if (matchingRuns.length !== 1) {
      return 'Expected one official SonarCloud Code Analysis check';
    }

    const [sonarCheckRun] = matchingRuns;
    evidence.checkHeadSha = sonarCheckRun.head_sha ?? null;
    evidence.checkConclusion = sonarCheckRun.conclusion ?? null;
    evidence.checkUrl = sonarCheckRun.html_url ?? null;

    if (evidence.checkHeadSha !== candidateSha) {
      return 'SonarCloud check head SHA does not match the candidate';
    }
    if (sonarCheckRun.status !== 'completed' || evidence.checkConclusion !== 'success') {
      return 'SonarCloud check has not completed successfully';
    }
    if (typeof evidence.checkUrl !== 'string' || !evidence.checkUrl.startsWith('https://github.com/')) {
      return 'SonarCloud check is missing its GitHub URL';
    }

    stage = 'Sonar quality gate lookup';
    const result = await sonarGet(pullRequest);
    const projectStatus = result?.projectStatus;
    evidence.qualityGateStatus = projectStatus?.status ?? null;

    stage = 'GitHub PR recheck';
    const recheckDetail = await readPull();
    if (recheckDetail) return `GitHub PR after Sonar lookup: ${recheckDetail}`;

    if (evidence.qualityGateStatus !== 'OK') return 'Sonar quality gate has not passed';

    const conditions = projectStatus.conditions;
    if (!Array.isArray(conditions) || conditions.length === 0) {
      return 'Sonar quality gate has no conditions';
    }
    if (conditions.some((condition) =>
      condition?.status !== 'OK' || typeof condition.metricKey !== 'string' || !condition.metricKey.trim(),
    )) {
      return 'Sonar quality gate has an unsuccessful or incomplete condition';
    }

    return null;
  } catch {
    return `${stage} failed`;
  }
}
