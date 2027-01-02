// One reading of the sign-up switch, shared by Better Auth (enforcement) and the auth pages (showing it before the
// form is filled in). A private instance sets DISABLE_SIGNUP=true once its owner has an account.
export function signUpDisabled(env: Record<string, string | undefined> = process.env): boolean {
    return env.DISABLE_SIGNUP === 'true';
}
