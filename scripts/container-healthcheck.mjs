try {
  const port = process.env.PORT || '3000';
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
    redirect: 'error',
    signal: AbortSignal.timeout(2_000),
  });
  const health = response.ok ? await response.json() : null;
  if (health?.checks?.database?.status !== 'up') process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
