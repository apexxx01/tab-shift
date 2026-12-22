export function evaluateCloud(evidence, sha) {
  if (!evidence) return 'cloud-gate-missing';
  if (evidence.detail) return 'cloud-gate-not-passed';
  const { repository, projectKey, pullRequest, checkUrl, checkConclusion, qualityGateStatus, candidateSha, checkHeadSha } = evidence;

  if (!/^[a-f0-9]{40}$/.test(sha ?? '') || candidateSha !== sha || checkHeadSha !== sha) {
    return 'cloud-gate-sha-mismatch';
  }

  if (repository !== 'apexxx01/tab-shift' ||
      projectKey !== 'apexxx01_tab-shift' ||
      !Number.isSafeInteger(pullRequest) || pullRequest < 1 ||
      typeof checkUrl !== 'string' ||
      !/^(https:\/\/github\.com\/apexxx01\/tab-shift\/runs\/\d+)$/.test(checkUrl)) {
    return 'cloud-gate-invalid';
  }

  if (qualityGateStatus !== 'OK' || checkConclusion !== 'success') {
    return 'cloud-gate-not-passed';
  }

  return 'cloud-gate-passed';
}
