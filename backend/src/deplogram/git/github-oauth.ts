export function githubCallbackUrl(): string {
  const origin = process.env.PUBLIC_API_URL || `http://localhost:${process.env.PORT || 3001}`;
  return process.env.GITHUB_CALLBACK_URL || new URL('/v1/git/callback', origin).href;
}

export function githubAuthorizationUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID ?? '',
    redirect_uri: githubCallbackUrl(),
    scope: 'repo',
    state,
  });
  return `https://github.com/login/oauth/authorize?${params}`;
}
